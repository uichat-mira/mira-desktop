import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import sharp from "sharp";

process.env.UI_CHAT_ATTACHMENTS_DIR = path.resolve(
  process.cwd(),
  "../.test-artifact/attachment-storage",
);

const { attachmentStorageRoot, attachmentStorageService } = await import(
  "./attachment-storage.service.js"
);

afterEach(async () => {
  await fs.rm(attachmentStorageRoot, { recursive: true, force: true });
});

describe("attachmentStorageService", () => {
  it.each([["png","image/png"],["jpeg","image/jpeg"],["webp","image/webp"]] as const)(
    "retains valid %s upload byte-for-byte",
    async (format,mimeType) => {
      const original=await sharp({create:{width:829,height:160,channels:3,background:"red"}}).toFormat(format).toBuffer();
      const saved=await attachmentStorageService.save({buffer:original,mimeType,originalName:"capture."+format});
      const stored=await attachmentStorageService.read(saved.fileName);
      expect(saved.contentType).toBe(mimeType);
      expect(stored.contentType).toBe(mimeType);
      expect(stored.buffer).toEqual(original);
      expect(saved.size).toBe(original.length);
    },
  );
  it("uses the actual inline encoding when an image name and MIME disagree",async()=>{
    const png=await sharp({create:{width:16,height:16,channels:3,background:"blue"}}).png().toBuffer();
    const saved=await attachmentStorageService.save({buffer:png,mimeType:"image/webp",originalName:"wrong.webp"});
    expect(saved.contentType).toBe("image/png");
    expect(saved.fileName).toMatch(/\.png$/);
    expect((await attachmentStorageService.read(saved.fileName)).buffer).toEqual(png);
  });
});
