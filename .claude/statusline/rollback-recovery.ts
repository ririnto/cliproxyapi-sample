import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import type { BigIntStats } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const databaseMagic = Buffer.from("SQLite format 3\0");
const journalMagic = Buffer.from("d9d505f920a163d7", "hex");
const walLittleEndianMagic = Buffer.from("377f0682", "hex");
const walBigEndianMagic = Buffer.from("377f0683", "hex");
const pendingMagic = Buffer.alloc(8);
const copyLimit = 16 * 1024 * 1024;
const copyBudgetMs = 250;
const pageSizes = new Set([
  512, 1024, 2048, 4096, 8192, 16_384, 32_768, 65_536
]);
const journalRecordsThroughEof = 0xff_ff_ff_ff;

interface FileCapture {
  bytes: Buffer;
  stat: BigIntStats;
}

const sameFile = (a: BigIntStats, b: BigIntStats) =>
  a.dev === b.dev &&
  a.ino === b.ino &&
  a.size === b.size &&
  a.mtimeNs === b.mtimeNs &&
  a.ctimeNs === b.ctimeNs;

const readStableFile = (
  file: string,
  allowEmpty = false
): FileCapture | null => {
  const fd = openSync(file, constants.O_NOFOLLOW + constants.O_NONBLOCK);
  let capture: FileCapture | null = null;
  try {
    const stat = fstatSync(fd, { bigint: true });
    const size = Number(stat.size);
    if (stat.isFile() && (size > 0 || allowEmpty) && size <= copyLimit) {
      const bytes = Buffer.alloc(size);
      const read = readSync(fd, bytes, 0, size, 0);
      if (read === size && sameFile(stat, fstatSync(fd, { bigint: true }))) {
        capture = { bytes, stat };
      }
    }
  } finally {
    closeSync(fd);
  }
  return capture;
};

const matchCapture = (file: string, initial: FileCapture) => {
  const captured = readStableFile(file, initial.bytes.length === 0);
  return (
    captured !== null &&
    initial.bytes.equals(captured.bytes) &&
    sameFile(initial.stat, captured.stat)
  );
};

const isAbsent = (file: string) =>
  lstatSync(file, { throwIfNoEntry: false }) === undefined;

const companionsAbsent = (file: string) =>
  isAbsent(`${file}-journal`) && isAbsent(`${file}-wal`);

const sqlitePageSize = (bytes: Buffer) => {
  let size = 0;
  if (
    bytes.length >= 100 &&
    bytes.subarray(0, 16).equals(databaseMagic) &&
    bytes[18] === bytes[19] &&
    (bytes[18] === 1 || bytes[18] === 2)
  ) {
    size = bytes.readUInt16BE(16);
  }
  return size === 1 ? 65_536 : size;
};

const validChecksum = (page: Buffer, nonce: number, expected: number) => {
  let checksum = nonce;
  for (let i = page.length - 200; i >= 0; i -= 200) {
    checksum += page[i];
  }
  return checksum % 4_294_967_296 === expected;
};

interface JournalLayout {
  database: Buffer;
  journal: Buffer;
  pageSize: number;
  pageCount: number;
  sectorSize: number;
  pages: Map<number, Buffer>;
}

const matchingHeader = (layout: JournalLayout, start: number) =>
  layout.journal.readUInt32BE(start + 16) === layout.pageCount &&
  layout.journal.readUInt32BE(start + 20) === layout.sectorSize &&
  layout.journal.readUInt32BE(start + 24) === layout.pageSize;

const originalPage = (layout: JournalLayout, index: number) =>
  layout.database.subarray(
    (index - 1) * layout.pageSize,
    index * layout.pageSize
  );

const readSegment = (
  layout: JournalLayout,
  start: number,
  count: number,
  pending: boolean
) => {
  const { journal, pageSize, sectorSize, pages, pageCount } = layout;
  const recordSize = pageSize + 8;
  const first = start + sectorSize;
  const end = first + count * recordSize;
  let result: number;
  if (count <= 0 || count > pageCount || end > journal.length) {
    result = -1;
  } else {
    const nonce = journal.readUInt32BE(start + 12);
    let offset = first;
    for (; offset < end; offset += recordSize) {
      const index = journal.readUInt32BE(offset);
      const page = journal.subarray(offset + 4, offset + 4 + pageSize);
      if (
        index === 0 ||
        index > pageCount ||
        pages.has(index) ||
        !validChecksum(
          page,
          nonce,
          journal.readUInt32BE(offset + recordSize - 4)
        )
      ) {
        break;
      }
      // SQLite skips an unfinished segment. Its pages must still match the main file.
      if (pending && !page.equals(originalPage(layout, index))) {
        break;
      }
      pages.set(index, page);
    }
    result = offset < end ? -1 : end;
  }
  return result;
};

const readLayout = (
  database: Buffer,
  journal: Buffer
): JournalLayout | null => {
  const pageSize = sqlitePageSize(database);
  let layout: JournalLayout | null;
  if (
    !pageSizes.has(pageSize) ||
    database.length % pageSize !== 0 ||
    journal.length <= 512 ||
    !journal.subarray(0, 8).equals(journalMagic) ||
    journal.subarray(-8).equals(journalMagic)
  ) {
    layout = null;
  } else {
    const sectorSize = journal.readUInt32BE(20);
    const pageCount = journal.readUInt32BE(16);
    layout =
      !pageSizes.has(sectorSize) ||
      pageCount === 0 ||
      pageCount * pageSize > database.length
        ? null
        : {
            database,
            journal,
            pageSize,
            pageCount,
            sectorSize,
            pages: new Map()
          };
  }
  return layout;
};

const parseJournal = (database: Buffer, journal: Buffer, deadline: number) => {
  const layout = readLayout(database, journal);
  if (layout !== null) {
    const { pageSize, sectorSize } = layout;
    let start = 0;
    while (start < journal.length) {
      if (
        start + sectorSize > journal.length ||
        performance.now() >= deadline ||
        !matchingHeader(layout, start)
      ) {
        return null;
      }
      const magic = journal.subarray(start, start + 8);
      const count = journal.readUInt32BE(start + 8);
      const pending = start !== 0 && count === 0 && magic.equals(pendingMagic);
      if (!pending && !magic.equals(journalMagic)) {
        return null;
      }
      const throughEof = start === 0 && count === journalRecordsThroughEof;
      const records =
        pending || throughEof
          ? (journal.length - start - sectorSize) / (pageSize + 8)
          : count;
      if (!Number.isInteger(records)) {
        return null;
      }
      if (pending && records === 0) {
        break;
      }
      const end = readSegment(layout, start, records, pending);
      if (end < 0) {
        return null;
      }
      start = Math.ceil(end / sectorSize) * sectorSize;
    }
  }
  return layout;
};

const verifiedRollback = (layout: JournalLayout, restored: Buffer) =>
  restored.length === layout.pageCount * layout.pageSize &&
  [...layout.pages].every(([index, page]) =>
    page.equals(
      restored.subarray((index - 1) * layout.pageSize, index * layout.pageSize)
    )
  );

type WalChecksum = [number, number];

const walChecksum = (
  bytes: Buffer,
  offset: number,
  length: number,
  bigEndian: boolean,
  previous: WalChecksum
): WalChecksum => {
  let [first, second] = previous;
  const word = (at: number) =>
    bigEndian ? bytes.readUInt32BE(at) : bytes.readUInt32LE(at);
  for (let i = offset; i < offset + length; i += 8) {
    first = (first + word(i) + second) % 4_294_967_296;
    second = (second + word(i + 4) + first) % 4_294_967_296;
  }
  return [first, second];
};

const checksumMatches = (
  bytes: Buffer,
  offset: number,
  [first, second]: WalChecksum
) =>
  bytes.readUInt32BE(offset) === first &&
  bytes.readUInt32BE(offset + 4) === second;

const walHeader = (wal: Buffer, pageSize: number) => {
  let header: { bigEndian: boolean; checksum: WalChecksum } | null;
  if (wal.length < 32 || !pageSizes.has(pageSize)) {
    header = null;
  } else {
    const magic = wal.subarray(0, 4);
    const bigEndian = magic.equals(walBigEndianMagic);
    if (
      (!bigEndian && !magic.equals(walLittleEndianMagic)) ||
      wal.readUInt32BE(4) !== 3_007_000 ||
      wal.readUInt32BE(8) !== pageSize
    ) {
      header = null;
    } else {
      const checksum = walChecksum(wal, 0, 24, bigEndian, [0, 0]);
      header = checksumMatches(wal, 24, checksum)
        ? { bigEndian, checksum }
        : null;
    }
  }
  return header;
};

const committedWal = (wal: Buffer, pageSize: number, deadline: number) => {
  const header = walHeader(wal, pageSize);
  const stride = 24 + pageSize;
  let committed: { frames: number; size: number } | null = null;
  if (header !== null) {
    let { checksum } = header;
    const { bigEndian } = header;
    const salts = wal.subarray(16, 24);
    for (let offset = 32; offset + stride <= wal.length; offset += stride) {
      if (performance.now() >= deadline) {
        return null;
      }
      // A reset WAL can retain frames from a prior salt generation beyond its end.
      if (!wal.subarray(offset + 8, offset + 16).equals(salts)) {
        break;
      }
      const page = wal.readUInt32BE(offset);
      const size = wal.readUInt32BE(offset + 4) * pageSize;
      const partial = walChecksum(wal, offset, 8, bigEndian, checksum);
      checksum = walChecksum(wal, offset + 24, pageSize, bigEndian, partial);
      if (
        page === 0 ||
        page * pageSize > copyLimit ||
        size > copyLimit ||
        !checksumMatches(wal, offset + 16, checksum)
      ) {
        return null;
      }
      if (size > 0) {
        committed = { frames: (offset - 32) / stride + 1, size };
      }
    }
  }
  return committed === null
    ? null
    : { ...committed, bytes: wal.subarray(0, 32 + committed.frames * stride) };
};

interface RecoveryPlan {
  companion: { suffix: "-journal" | "-wal"; bytes: Buffer } | null;
  frames: number | null;
  verify: (restored: Buffer) => boolean;
}

const recoveryPlan = (
  database: Buffer,
  companion: Buffer,
  deadline: number
): RecoveryPlan | null => {
  let plan: RecoveryPlan | null;
  if (database[18] === 2) {
    const wal = committedWal(companion, sqlitePageSize(database), deadline);
    plan =
      wal === null
        ? null
        : {
            companion: { suffix: "-wal", bytes: wal.bytes },
            frames: wal.frames,
            verify: (restored) => restored.length === wal.size
          };
  } else {
    const journal = parseJournal(database, companion, deadline);
    plan =
      journal === null
        ? null
        : {
            companion: { suffix: "-journal", bytes: companion },
            frames: null,
            verify: (restored) => verifiedRollback(journal, restored)
          };
  }
  return plan;
};

const captureRecovery = (file: string, deadline: number) => {
  const parent = path.dirname(file);
  const parentStat = statSync(parent, { bigint: true });
  const noCompanions = companionsAbsent(file);
  const database = readStableFile(file);
  let capture: {
    database: FileCapture;
    plan: RecoveryPlan;
    unchanged: () => boolean;
  } | null;
  if (database !== null && pageSizes.has(sqlitePageSize(database.bytes))) {
    const wal = database.bytes[18] === 2;
    const companionFile = `${file}${wal ? "-wal" : "-journal"}`;
    // With normal rollback journaling, a clean writer has no spill to undo.
    const cleanRollback = !wal && noCompanions;
    const companion = cleanRollback ? null : readStableFile(companionFile, wal);
    const unchanged = () =>
      sameFile(database.stat, lstatSync(file, { bigint: true })) &&
      (companion === null
        ? cleanRollback &&
          companionsAbsent(file) &&
          sameFile(parentStat, statSync(parent, { bigint: true }))
        : sameFile(
            companion.stat,
            lstatSync(companionFile, { bigint: true })
          ) && isAbsent(`${file}${wal ? "-journal" : "-wal"}`));
    if (
      matchCapture(file, database) &&
      (companion === null || matchCapture(companionFile, companion)) &&
      unchanged()
    ) {
      const plan: RecoveryPlan | null =
        companion === null || (wal && companion.bytes.length === 0)
          ? {
              companion: null,
              frames: null,
              verify: (restored) => database.bytes.equals(restored)
            }
          : recoveryPlan(database.bytes, companion.bytes, deadline);
      capture = plan === null ? null : { database, plan, unchanged };
    } else {
      capture = null;
    }
  } else {
    capture = null;
  }
  return capture;
};

const restoreCopy = (copy: string, frames: number | null) => {
  using db = new DatabaseSync(copy, { timeout: 0 });
  let restored = false;
  if (db.prepare("PRAGMA quick_check(1)").get()?.quick_check === "ok") {
    if (frames === null) {
      restored = true;
    } else {
      const checkpoint = db.prepare("PRAGMA wal_checkpoint(FULL)").get();
      restored =
        checkpoint?.busy === 0 &&
        checkpoint.log === frames &&
        checkpoint.checkpointed === frames;
    }
  }
  return restored;
};

export const recoverLockedUsage = <T>(
  file: string,
  read: (db: DatabaseSync) => T
): T | null => {
  const deadline = performance.now() + copyBudgetMs;
  let directory: string | null = null;
  let usage: T | null = null;
  try {
    const capture = captureRecovery(file, deadline);
    if (capture !== null && performance.now() < deadline) {
      const { database, plan, unchanged } = capture;
      directory = mkdtempSync(path.join(tmpdir(), "codex-usage-recovery-"));
      const copy = path.join(directory, "usage.sqlite");
      writeFileSync(copy, database.bytes, { mode: 0o600, flag: "wx" });
      if (plan.companion !== null) {
        const { suffix, bytes } = plan.companion;
        writeFileSync(`${copy}${suffix}`, bytes, { mode: 0o600, flag: "wx" });
      }
      if (restoreCopy(copy, plan.frames)) {
        const restored = readStableFile(copy);
        if (
          restored !== null &&
          companionsAbsent(copy) &&
          plan.verify(restored.bytes) &&
          unchanged() &&
          performance.now() < deadline
        ) {
          using db = new DatabaseSync(copy, { readOnly: true, timeout: 0 });
          usage = read(db);
        }
      }
    }
  } catch {
    return null;
  } finally {
    if (directory !== null) {
      rmSync(directory, { recursive: true, force: true });
    }
  }
  return usage;
};
