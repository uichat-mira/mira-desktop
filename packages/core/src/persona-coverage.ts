export type PersonaFieldCoverage =
  | { status: "full" }
  | { status: "shortened"; reason: "budget" }
  | { status: "omitted"; reason: "empty" | "budget" };

// Estimates cover the serialized persona section alone. No raw draft or runtime credentials.
export interface PersonaCoverage {
  budgetTokens: number;
  estimatedTokens: number;
  fields: Record<
    "name" | "preferences" | "instructions" | "persona" | "description" | "style" |
    "constraints" | "worldview" | "scenario" | "exampleDialogues",
    PersonaFieldCoverage
  >;
}
