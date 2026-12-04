import * as Action from "@gjermundgaraba/effect-actions/Action";
import { Effect, FileSystem, Path, Schema } from "effect";
import type { PlatformError } from "effect/PlatformError";

import { bytesOf, head, limits, linesOf } from "./output.ts";
import type { Cut } from "./output.ts";

export class FileNotFound extends Schema.TaggedError<
  FileNotFound,
  { readonly brand: unique symbol }
>()("FileNotFound", { path: Schema.String, message: Schema.String }) {}

export class NotAFile extends Schema.TaggedError<
  NotAFile,
  { readonly brand: unique symbol }
>()("NotAFile", {
  path: Schema.String,
  message: Schema.String,
}) {}

export class BinaryFile extends Schema.TaggedError<
  BinaryFile,
  { readonly brand: unique symbol }
>()("BinaryFile", {
  path: Schema.String,
  message: Schema.String,
}) {}

export class ImageTooLarge extends Schema.TaggedError<
  ImageTooLarge,
  { readonly brand: unique symbol }
>()("ImageTooLarge", {
  path: Schema.String,
  bytes: Schema.Int,
  message: Schema.String,
}) {}

export class OffsetPastEnd extends Schema.TaggedError<
  OffsetPastEnd,
  { readonly brand: unique symbol }
>()("OffsetPastEnd", {
  path: Schema.String,
  offset: Schema.Int,
  lines: Schema.Int,
  message: Schema.String,
}) {}

export class FileUnavailable extends Schema.TaggedError<
  FileUnavailable,
  { readonly brand: unique symbol }
>()("FileUnavailable", { path: Schema.String, message: Schema.String }) {}

export const FilePath = Schema.String.annotate({
  description:
    "The file's path, absolute or relative to the directory clankerhands runs in.",
});

const imageLimitBytes = 10 * 1024 * 1024;

const startsWith = (
  bytes: Uint8Array,
  at: number,
  signature: readonly number[]
): boolean => signature.every((byte, index) => bytes[at + index] === byte);

const ascii = (text: string): readonly number[] => [
  ...new TextEncoder().encode(text),
];

const imageTypes = [
  {
    mimeType: "image/png",
    matches: (bytes: Uint8Array) =>
      startsWith(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  },
  {
    mimeType: "image/jpeg",
    matches: (bytes: Uint8Array) => startsWith(bytes, 0, [0xff, 0xd8, 0xff]),
  },
  {
    mimeType: "image/gif",
    matches: (bytes: Uint8Array) =>
      startsWith(bytes, 0, ascii("GIF87a")) ||
      startsWith(bytes, 0, ascii("GIF89a")),
  },
  {
    mimeType: "image/webp",
    matches: (bytes: Uint8Array) =>
      startsWith(bytes, 0, ascii("RIFF")) &&
      startsWith(bytes, 8, ascii("WEBP")),
  },
];

const imageTypeOf = (bytes: Uint8Array): string | undefined =>
  imageTypes.find(({ matches }) => matches(bytes))?.mimeType;

export const Read = Action.make("read", {
  description: [
    "Read a text file, or see an image. Lines come back numbered, as the line number, a tab, then the line.",
    `A page holds at most ${limits.lines} lines or ${limits.bytes / 1024} KB; when a file is longer, the answer ends with the offset to read next.`,
    "The numbers are not part of the file: leave them out of anything you pass to edit.",
    `A PNG, JPEG, GIF or WebP image up to ${imageLimitBytes / 1024 / 1024} MB comes back as the image itself, so you can see what it shows.`,
  ].join(" "),
  input: {
    path: FilePath,
    offset: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
    ).annotate({
      description: "The line to start at, counting from 1. Defaults to 1.",
    }),
    limit: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
    ).annotate({
      description: `How many lines to read at most. Defaults to ${limits.lines}, the most a page holds.`,
    }),
  },
  success: Schema.Union([Schema.String, Action.Image]),
  error: [
    FileNotFound,
    NotAFile,
    BinaryFile,
    ImageTooLarge,
    OffsetPastEnd,
    FileUnavailable,
  ],
  readOnly: true,
  caller: Action.Anyone,
});

interface PageFacts {
  readonly path: string;
  readonly offset: number;
  readonly total: number;
  readonly page: Cut;
}

const pageText = ({ path, offset, total, page }: PageFacts): string => {
  if (total === 0) {
    return `[${path} is empty.]`;
  }

  if (page._tag === "LinePart") {
    const shown = bytesOf(page.part) - bytesOf(`${offset}\t`);

    return `${page.part}\n\n[Line ${offset} is longer than ${limits.bytes / 1024} KB, and this shows its first ${shown} bytes. Read the rest of it with shell: sed -n '${offset}p' '${path}' | tail -c +${shown + 1}${offset < total ? `. Then continue with offset=${offset + 1}.` : "."}]`;
  }

  const last = offset + page.lines.length - 1;
  const body = page.lines.join("\n");

  if (last < total) {
    return `${body}\n\n[Showing lines ${offset}-${last} of ${total}. Use offset=${last + 1} to continue.]`;
  }

  return body;
};

const hasNulInFirst8K = (bytes: Uint8Array): boolean =>
  bytes.subarray(0, 8192).includes(0);

export const failureOf = (path: string, error: PlatformError) =>
  error.reason._tag === "NotFound"
    ? new FileNotFound({ path, message: `${path} does not exist.` })
    : new FileUnavailable({
        path,
        message: `${path} could not be used: ${error.reason.message}`,
      });

export const read = Action.implement(
  Read,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;

    return ({ path: given, offset = 1, limit = limits.lines }) => {
      const path = paths.resolve(given);

      return Effect.gen(function* () {
        const info = yield* fs.stat(path);

        if (info.type !== "File") {
          return yield* new NotAFile({
            path,
            message: `${path} is a ${info.type.toLowerCase()}, not a file. List it with shell: ls -la '${path}'`,
          });
        }

        const bytes = yield* fs.readFile(path);
        const mimeType = imageTypeOf(bytes);

        if (mimeType !== undefined) {
          if (bytes.length > imageLimitBytes) {
            const megabytes = (bytes.length / 1024 / 1024).toFixed(1);

            return yield* new ImageTooLarge({
              path,
              bytes: bytes.length,
              message: `${path} is a ${megabytes} MB image, larger than the ${imageLimitBytes / 1024 / 1024} MB read shows. Make a smaller copy with shell, such as magick '${path}' -resize 2000x2000 /tmp/smaller.png, and read that.`,
            });
          }

          return { data: bytes, mimeType };
        }

        if (hasNulInFirst8K(bytes)) {
          return yield* new BinaryFile({
            path,
            message: `${path} is a binary file, which read does not show. Inspect it with shell, such as file '${path}' or xxd '${path}' | head.`,
          });
        }

        const all = linesOf(new TextDecoder().decode(bytes));

        if (all.length > 0 && offset > all.length) {
          return yield* new OffsetPastEnd({
            path,
            offset,
            lines: all.length,
            message: `${path} has ${all.length} lines, so there is nothing at offset ${offset}.`,
          });
        }

        const numbered = all
          .slice(offset - 1)
          .map((line, index) => `${offset + index}\t${line}`);

        const page = head(numbered, {
          ...limits,
          lines: Math.min(limit, limits.lines),
        });

        return pageText({ path, offset, total: all.length, page });
      }).pipe(
        Effect.catchTag("PlatformError", (error) =>
          Effect.fail(failureOf(path, error))
        )
      );
    };
  })
);

export const Write = Action.make("write", {
  description: [
    "Write a file whole, creating it and any missing parent directories, or replacing what it held.",
    "To change part of an existing file, use edit instead.",
  ].join(" "),
  input: {
    path: FilePath,
    content: Schema.String.annotate({
      description: "Everything the file should hold.",
    }),
  },
  success: Schema.String,
  error: [FileNotFound, NotAFile, FileUnavailable],
  readOnly: false,
  caller: Action.Anyone,
  mcp: { destructiveHint: true },
});

export const write = Action.implement(
  Write,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;

    return ({ path: given, content }) => {
      const path = paths.resolve(given);

      return Effect.gen(function* () {
        const existing = yield* fs.stat(path).pipe(
          Effect.map((info) => info.type),
          Effect.orElseSucceed(() => "Missing" as const)
        );

        if (existing !== "Missing" && existing !== "File") {
          return yield* new NotAFile({
            path,
            message: `${path} is a ${existing.toLowerCase()}, so write did not replace it.`,
          });
        }

        yield* fs.makeDirectory(paths.dirname(path), { recursive: true });
        yield* fs.writeFileString(path, content);

        const verb = existing === "Missing" ? "Created" : "Overwrote";

        const count = linesOf(content).length;

        return `${verb} ${path} (${count} ${count === 1 ? "line" : "lines"}).`;
      }).pipe(
        Effect.catchTag("PlatformError", (error) =>
          Effect.fail(failureOf(path, error))
        )
      );
    };
  })
);
