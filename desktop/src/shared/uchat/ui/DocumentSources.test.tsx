// @vitest-environment jsdom
import { render, screen, fireEvent } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { getAtlasDocumentVersion } from "@/shared/api/atlas";
import { DocumentSources } from "./DocumentSources";

vi.mock("@/shared/api/atlas", () => ({getAtlasDocumentVersion: vi.fn()}));
vi.mock("react-i18next", () => ({useTranslation: () => ({ t: (key:string) => key })}));

test.each([1, 2])("only opens the cited UTF-16 interval, returned version %i", async version => {
  vi.mocked(getAtlasDocumentVersion).mockResolvedValue({
    documentId:"doc", version, content:"🌊source suffix", createdAt:"", origin:"manual",
    sourcePath:"", mediaType:"text/plain", contentHash:"",
  } as Awaited<ReturnType<typeof getAtlasDocumentVersion>>);
  render(<DocumentSources sources={[{documentId:"doc",version:1,startOffset:2,endOffset:8}]} />);
  fireEvent.click(screen.getByRole("button", {name:/agent.source/}));
  expect(getAtlasDocumentVersion).toHaveBeenCalledWith("doc",1);
  expect(await screen.findByText(version === 1 ? "source" : "atlas.settings.agent.unavailable")).toBeInTheDocument();
  expect(screen.queryByText(/suffix/)).toBeNull();
});
