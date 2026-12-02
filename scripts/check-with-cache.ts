import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import type { BigIntStats } from "node:fs";
import {
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const git = (...args: string[]) =>
  execFileSync("git", args, {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "ignore"]
  });
const args = process.argv.slice(2);
const pnpm = process.env.npm_execpath;

const metadata = (stats: BigIntStats) =>
  `${stats.dev}:${stats.ino}:${stats.mode}:${stats.size}:${stats.ctimeNs}:${stats.mtimeNs}`;

const cacheKey = (): string | undefined => {
  if (
    pnpm === undefined ||
    args.length > 0 ||
    process.env.CI !== undefined ||
    process.env.NODE_OPTIONS !== undefined ||
    process.env.NODE_PATH !== undefined ||
    process.env.GIT_INDEX_FILE !== undefined ||
    process.env.GIT_DIR !== undefined ||
    process.env.GIT_WORK_TREE !== undefined
  ) {
    return undefined;
  }
  try {
    const tempDirectory = tmpdir();
    const tempStats = statSync(tempDirectory, { bigint: true });
    const changes = git("status", "--porcelain=v1", "-z", "--ignored=matching");
    if (
      !tempStats.isDirectory() ||
      changes
        .split("\0")
        .some(
          (entry) =>
            entry !== "" &&
            entry !== "!! node_modules/" &&
            !entry.startsWith("!! .husky/_/")
        ) ||
      !["node_modules/.pnpm", "node_modules"].every((directory) =>
        lstatSync(directory).isDirectory()
      )
    ) {
      return undefined;
    }

    const key = createHash("sha256");
    const add = (value: string) => key.update(`${value.length}:${value}`);
    add(
      JSON.stringify(
        Object.keys(process.env)
          .toSorted((left, right) => left.localeCompare(right))
          .map((name) => [name, process.env[name]])
      )
    );
    add(tempDirectory);
    add(
      `${tempStats.dev}:${tempStats.ino}:${tempStats.mode}:${tempStats.uid}:${tempStats.gid}`
    );
    add(metadata(statSync(process.execPath, { bigint: true })));
    add(metadata(statSync(pnpm, { bigint: true })));
    add(git("config", "--null", "--list"));
    for (const file of git("ls-files", "-z").split("\0").filter(Boolean)) {
      add(file);
      const stats = lstatSync(file);
      if (stats.isSymbolicLink()) {
        const target = readlinkSync(file);
        if (
          path
            .relative(process.cwd(), path.resolve(path.dirname(file), target))
            .startsWith("..")
        ) {
          return undefined;
        }
        add(target);
      } else if (stats.isFile()) {
        add(String(stats.mode));
        add(createHash("sha256").update(readFileSync(file)).digest("hex"));
      } else {
        return undefined;
      }
    }

    const dependencies = path.resolve("node_modules");
    const installed = readdirSync(dependencies, {
      recursive: true,
      withFileTypes: true
    });
    const files = installed
      .map(({ name, parentPath }) => path.join(parentPath, name))
      .toSorted((left, right) => left.localeCompare(right));
    for (const file of files) {
      add(file);
      const stats = lstatSync(file, { bigint: true });
      add(metadata(stats));
      if (stats.isSymbolicLink()) {
        const target = readlinkSync(file);
        if (
          path
            .relative(dependencies, path.resolve(path.dirname(file), target))
            .startsWith("..")
        ) {
          return undefined;
        }
        add(target);
      }
    }
    return key.digest("hex");
  } catch {
    return undefined;
  }
};

const readReceipt = (receipt: string) => {
  try {
    return readFileSync(receipt, "utf-8");
  } catch {
    return "";
  }
};

const run = async () => {
  const key = cacheKey();
  let receipt: string | undefined;
  try {
    receipt = path.join(
      git("rev-parse", "--absolute-git-dir").trimEnd(),
      "pre-push-checks"
    );
    if (key !== undefined) {
      const previous = readReceipt(receipt);
      if (previous.startsWith(`${key}\n`) && previous.length > key.length + 1) {
        process.stdout.write("Reusing the last complete pnpm check result.\n");
        process.stdout.write(previous.slice(key.length + 1));
        return 0;
      }
    }
    rmSync(receipt, { force: true });
  } catch {
    receipt = undefined;
  }

  const child = spawn(pnpm ?? "pnpm", ["check", ...args], {
    stdio: ["inherit", "pipe", "inherit"]
  });
  const output: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => {
    process.stdout.write(chunk);
    if (key !== undefined && receipt !== undefined) {
      output.push(chunk);
    }
  });
  const result: unknown[] = await once(child, "close");
  const [code] = result;

  if (
    code === 0 &&
    receipt !== undefined &&
    key !== undefined &&
    output.length > 0 &&
    cacheKey() === key
  ) {
    let temporary: string | undefined;
    try {
      temporary = mkdtempSync(`${receipt}-`);
      const receiptFile = path.join(temporary, "result");
      writeFileSync(
        receiptFile,
        Buffer.concat([Buffer.from(`${key}\n`), ...output]),
        { mode: 0o600 }
      );
      renameSync(receiptFile, receipt);
    } catch {
      // The check already succeeded even if the result cannot be saved.
    } finally {
      if (temporary !== undefined) {
        rmSync(temporary, { force: true, recursive: true });
      }
    }
  }
  return typeof code === "number" ? code : 1;
};

process.exitCode = await run();
