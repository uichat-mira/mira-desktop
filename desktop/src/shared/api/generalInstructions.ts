import { get, patch } from "../lib/request";

export interface GeneralInstructions {
  text: string;
  revision: number;
}

const path = "/general-instructions";
export const getGeneralInstructions = () => get<GeneralInstructions>(path);
export const saveGeneralInstructions = (expectedRevision: number, text: string) =>
  patch<GeneralInstructions>(path, { expectedRevision, text });
