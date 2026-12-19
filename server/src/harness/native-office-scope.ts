const nativeOfficeIds = new Set(["office_document", "office_pdf", "office_spreadsheet", "office_presentation"]);
export const isNativeOfficeTool = (id: string) => nativeOfficeIds.has(id);
