import {
  BookOpenText,
  BookText,
  Globe2,
  MessagesSquare,
  PenLine,
  ShieldAlert,
  User,
} from "lucide-react";
import type { RoleField, FieldMeta } from "./types";

export const ROLE_FIELDS: RoleField[] = [
  "description",
  "worldview",
  "persona",
  "scenario",
  "exampleDialogues",
  "style",
  "constraints",
];

export const FIELD_META: Record<RoleField, FieldMeta> = {
  description: { icon: BookText },
  worldview: { icon: Globe2 },
  persona: { icon: User },
  scenario: { icon: BookOpenText },
  exampleDialogues: { icon: MessagesSquare },
  style: { icon: PenLine },
  constraints: { icon: ShieldAlert },
};
