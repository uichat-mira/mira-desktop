const nativeOfficeIds = new Set(["office_document", "office_pdf"]);
export const isNativeOfficeTool = (id: string) => nativeOfficeIds.has(id);
