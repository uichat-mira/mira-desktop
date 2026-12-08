import sharp from "sharp";
import { test, expect } from "vitest";
import { projectNativeResult, MAX_NATIVE_RESULT_IMAGES, MAX_NATIVE_RESULT_IMAGE_BYTES } from "./native-images";

test("native image validation rejects MIME, malformed encoding, size/count and cancellation",async()=>{
  const data=(await sharp({create:{width:20,height:20,channels:3,background:"red"}}).png().toBuffer()).toString("base64");
  const image={data,mimeType:"image/png"};
  expect(await projectNativeResult("fixture",[image],true)).toEqual({output:[{type:"text",text:"fixture"},{type:"image",...image}],imageError:false});
  for(const images of [[{...image,mimeType:"image/jpeg"}],[{...image,data:"YWJj"}],[{...image,data:"AAAA=="}],[{...image,data:"A".repeat(Math.ceil(MAX_NATIVE_RESULT_IMAGE_BYTES/3)*4+4)}],Array(MAX_NATIVE_RESULT_IMAGES+1).fill(image)]){
    const result=await projectNativeResult("fixture",images,true);
    expect(result.imageError).toBe(true);
    expect(result.output.every(b=>b.type==="text")).toBe(true);
  }
  const signal=AbortSignal.abort();
  expect((await projectNativeResult("fixture",[image],true,signal)).imageError).toBe(true);
  expect((await projectNativeResult("fixture",[image],false)).imageError).toBe(true);
});
