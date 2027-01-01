import { expect, it } from "vitest";
import { personaSlot, projectPersona, redactSettings } from "./persona-projection";

const persona = {
  text: "ROLE-TEXT",
  privateTerms: ["我", "自然", "小船", 'A"quoted'],
  privateAddress: "小船",
};

it("expands only the host's exact current section", () => {
  const slot = "<persona>\n" + personaSlot("original") + "\n</persona>";
  expect(projectPersona("original", persona, slot)).toBe("<persona>\nROLE-TEXT\n</persona>");
  expect(projectPersona("original", persona, "prefix " + slot)).toBeNull();
  expect(projectPersona("different", persona, slot)).toBeNull();
  expect(projectPersona("original", undefined, slot)).toBeNull();
});

it("protects copied settings without prohibiting ordinary words or the user's subject", () => {
  for (const value of ["小船，帮忙看看", "请称呼我为小船", "昵称：小船", "语气：自然", JSON.stringify({ goal: 'A"quoted' })]) {
    expect(redactSettings(persona, value)).not.toBe(value);
  }
  for (const value of ["我选择自然地描述", "画一条小船", "小船"]) {
    expect(redactSettings(persona, value, "小船")).toBe(value);
  }
});
