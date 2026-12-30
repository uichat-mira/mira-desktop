import { estimateTextAndImageContentTokens } from "pi-ai-durable/utils/estimate";
import sharp from "sharp";
import { test, expect } from "vitest";
import { projectNativeResult, MAX_NATIVE_RESULT_IMAGES, MAX_NATIVE_RESULT_IMAGE_BYTES } from "./native-images";

test("native image fitting preserves bytes, repairs MIME, rejects malformed encoding, size/count and cancellation",async()=>{
  const data=(await sharp({create:{width:20,height:20,channels:3,background:"red"}}).png().toBuffer()).toString("base64");
  const image={data,mimeType:"image/png"};
  expect(await projectNativeResult("fixture",[image],true)).toEqual({output:[{type:"text",text:"fixture"},{type:"image",...image}],imageError:false});
  const repaired=await projectNativeResult("fixture",[{...image,mimeType:"image/jpeg"}],true);
  expect(repaired.imageError).toBe(false);
  expect(repaired.output).toContainEqual({type:"image",...image});
  expect(repaired.output).toContainEqual({type:"text",text:"Image MIME corrected from image/jpeg to image/png."});
  for(const images of [[{...image,data:"YWJj"}],[{...image,data:"AAAA=="}],[{...image,data:"A".repeat(Math.ceil(MAX_NATIVE_RESULT_IMAGE_BYTES/3)*4+4)}],Array(MAX_NATIVE_RESULT_IMAGES+1).fill(image)]){
    const result=await projectNativeResult("fixture",images,true);
    expect(result.imageError).toBe(true);
    expect(result.output.every(b=>b.type==="text")).toBe(true);
  }
  const signal=AbortSignal.abort();
  expect((await projectNativeResult("fixture",[image],true,signal)).imageError).toBe(true);
  expect((await projectNativeResult("fixture",[image],false)).imageError).toBe(true);
});

test("a fitted group counts the receipt, correction notes and every image against available room", async () => {
  const data = (await sharp({create:{width:24,height:16,channels:3,background:"blue"}}).png().toBuffer()).toString("base64");
  const images = ["image/png", "image/jpeg"].map(mimeType => ({ data, mimeType }));
  const project = (room?: number) => projectNativeResult("Synthetic receipt", images, true, undefined, undefined, room);
  const fitted = await project();
  const cost = estimateTextAndImageContentTokens(fitted.output);
  expect(fitted.output).toHaveLength(4);
  expect(await project(cost)).toEqual(fitted);
  for (const room of [0, cost - 1]) {
    const result = await project(room);
    expect(result.imageError).toBe(true);
    expect(result.output).toEqual([{type:"text",text:expect.stringMatching(/2 images.*withheld.*do not repeat/i)}]);
  }
});

test("upstream fit resizes only the model copy and reports original coordinates",async()=>{
  const original=await sharp({create:{width:2500,height:2200,channels:3,background:"green"}}).png().toBuffer();
  const result=await projectNativeResult("fixture",[{data:original.toString("base64"),mimeType:"image/png"}],true);
  expect(result.imageError).toBe(false);
  const image=result.output.find(block=>block.type==="image");
  expect(image).toBeDefined();
  const meta=await sharp(Buffer.from(image!.data,"base64")).metadata();
  expect([meta.width,meta.height]).toEqual([2000,1760]);
  expect(result.output).toContainEqual({type:"text",text:expect.stringContaining("Multiply coordinates by 1.25")});
  expect((await sharp(original).metadata()).width).toBe(2500);
});
