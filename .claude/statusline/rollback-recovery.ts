import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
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

const sameFile = (a: BigIntStats, b: BigIntStats) =>
  a.dev === b.dev &&
  a.ino === b.ino &&
  a.size === b.size &&
  a.mtimeNs === b.mtimeNs &&
  a.ctimeNs === b.ctimeNs;

const readStableFile = (file: string) => {
  const fd = openSync(file, constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd, { bigint: true });
    const size = Number(stat.size);
    if (stat.isFile() && size > 0 && size <= copyLimit) {
      const bytes = Buffer.alloc(size);
      const read = readSync(fd, bytes, 0, size, 0);
      if (read === size && sameFile(stat, fstatSync(fd, { bigint: true }))) {
        return { bytes, stat };
      }
    }
    return null;
  } finally {
    closeSync(fd);
  }
};

const matchCapture = (
  file: string,
  initial: NonNullable<ReturnType<typeof readStableFile>>
) => {
  const captured = readStableFile(file);
  return (
    captured !== null &&
    initial.bytes.equals(captured.bytes) &&
    sameFile(initial.stat, captured.stat)
  );
};

const pairUnchanged = (
  file: string,
  database: BigIntStats,
  companion: BigIntStats,
  suffix: "-journal" | "-wal"
) =>
  sameFile(database, lstatSync(file, { bigint: true })) &&
  sameFile(companion, lstatSync(`${file}${suffix}`, { bigint: true })) &&
  !existsSync(`${file}${suffix === "-wal" ? "-journal" : "-wal"}`);

const sqlitePageSize = (bytes: Buffer) => {
  if (
    bytes.length >= 100 &&
    bytes.subarray(0, 16).equals(databaseMagic) &&
    bytes[18] === bytes[19] &&
    (bytes[18] === 1 || bytes[18] === 2)
  ) {
    const size = bytes.readUInt16BE(16);
    return size === 1 ? 65_536 : size;
  }
  return 0;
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
  if (count <= 0 || count > pageCount || end > journal.length) {
    return -1;
  }
  const nonce = journal.readUInt32BE(start + 12);
  for (let offset = first; offset < end; offset += recordSize) {
    const index = journal.readUInt32BE(offset);
    const page = journal.subarray(offset + 4, offset + 4 + pageSize);
    if (
      index === 0 ||
      index > pageCount ||
      pages.has(index) ||
      !validChecksum(page, nonce, journal.readUInt32BE(offset + recordSize - 4))
    ) {
      return -1;
    }
    // SQLite skips an unfinished segment. Its pages must still match the main file.
    if (pending && !page.equals(originalPage(layout, index))) {
      return -1;
    }
    pages.set(index, page);
  }
  return end;
};

const readLayout = (
  database: Buffer,
  journal: Buffer
): JournalLayout | null => {
  const pageSize = sqlitePageSize(database);
  if (
    !pageSizes.has(pageSize) ||
    database.length % pageSize !== 0 ||
    journal.length <= 512 ||
    !journal.subarray(0, 8).equals(journalMagic) ||
    journal.subarray(-8).equals(journalMagic)
  ) {
    return null;
  }
  const sectorSize = journal.readUInt32BE(20);
  const pageCount = journal.readUInt32BE(16);
  if (
    !pageSizes.has(sectorSize) ||
    pageCount === 0 ||
    pageCount * pageSize > database.length
  ) {
    return null;
  }
  return {
    database,
    journal,
    pageSize,
    pageCount,
    sectorSize,
    pages: new Map()
  };
};

const parseJournal = (database: Buffer, journal: Buffer, deadline: number) => {
  const layout = readLayout(database, journal);
  if (layout === null) {
    return null;
  }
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
    const records = pending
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
  if (wal.length < 32 || !pageSizes.has(pageSize)) {
    return null;
  }
  const magic = wal.subarray(0, 4);
  const bigEndian = magic.equals(walBigEndianMagic);
  if (
    (!bigEndian && !magic.equals(walLittleEndianMagic)) ||
    wal.readUInt32BE(4) !== 3_007_000 ||
    wal.readUInt32BE(8) !== pageSize
  ) {
    return null;
  }
  const checksum = walChecksum(wal, 0, 24, bigEndian, [0, 0]);
  return checksumMatches(wal, 24, checksum) ? { bigEndian, checksum } : null;
};

const committedWal = (wal: Buffer, pageSize: number, deadline: number) => {
  const header = walHeader(wal, pageSize);
  const stride = 24 + pageSize;
  if (header === null || (wal.length - 32) % stride !== 0) {
    return null;
  }
  let { checksum } = header;
  const { bigEndian } = header;
  const salts = wal.subarray(16, 24);
  let committed: { frames: number; size: number } | null = null;
  for (let offset = 32; offset < wal.length; offset += stride) {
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
  return committed === null
    ? null
    : { ...committed, bytes: wal.subarray(0, 32 + committed.frames * stride) };
};

interface RecoveryPlan {
  suffix: "-journal" | "-wal";
  bytes: Buffer;
  frames: number | null;
  verify: (restored: Buffer) => boolean;
}

const recoveryPlan = (
  database: Buffer,
  companion: Buffer,
  deadline: number
): RecoveryPlan | null => {
  if (database[18] === 2) {
    const wal = committedWal(companion, sqlitePageSize(database), deadline);
    return wal === null
      ? null
      : {
          suffix: "-wal",
          bytes: wal.bytes,
          frames: wal.frames,
          verify: (restored) => restored.length === wal.size
        };
  }
  const journal = parseJournal(database, companion, deadline);
  return journal === null
    ? null
    : {
        suffix: "-journal",
        bytes: companion,
        frames: null,
        verify: (restored) => verifiedRollback(journal, restored)
      };
};

const restoreCopy = (copy: string, frames: number | null) => {
  using db = new DatabaseSync(copy, { timeout: 0 });
  if (db.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok") {
    return false;
  }
  if (frames === null) {
    return true;
  }
  const checkpoint = db.prepare("PRAGMA wal_checkpoint(FULL)").get();
  return (
    checkpoint?.busy === 0 &&
    checkpoint.log === frames &&
    checkpoint.checkpointed === frames
  );
};

export const recoverLockedUsage = <T>(
  file: string,
  read: (db: DatabaseSync) => T
): T | null => {
  const deadline = performance.now() + copyBudgetMs;
  let directory: string | null = null;
  try {
    const database = readStableFile(file);
    if (database === null || sqlitePageSize(database.bytes) === 0) {
      return null;
    }
    const suffix = database.bytes[18] === 2 ? "-wal" : "-journal";
    const companionFile = `${file}${suffix}`;
    const companion = readStableFile(companionFile);
    if (
      companion === null ||
      !matchCapture(file, database) ||
      !matchCapture(companionFile, companion) ||
      !pairUnchanged(file, database.stat, companion.stat, suffix)
    ) {
      return null;
    }
    const plan = recoveryPlan(database.bytes, companion.bytes, deadline);
    if (plan === null || performance.now() >= deadline) {
      return null;
    }
    directory = mkdtempSync(path.join(tmpdir(), "codex-usage-recovery-"));
    const copy = path.join(directory, "usage.sqlite");
    const copiedCompanion = `${copy}${plan.suffix}`;
    writeFileSync(copy, database.bytes, { mode: 0o600, flag: "wx" });
    writeFileSync(copiedCompanion, plan.bytes, { mode: 0o600, flag: "wx" });
    if (!restoreCopy(copy, plan.frames)) {
      return null;
    }
    const restored = readStableFile(copy);
    if (
      existsSync(copiedCompanion) ||
      restored === null ||
      !plan.verify(restored.bytes) ||
      !pairUnchanged(file, database.stat, companion.stat, suffix) ||
      performance.now() >= deadline
    ) {
      return null;
    }
    using db = new DatabaseSync(copy, { readOnly: true, timeout: 0 });
    return read(db);
  } catch {
    return null;
  } finally {
    if (directory !== null) {
      rmSync(directory, { recursive: true, force: true });
    }
  }
};
