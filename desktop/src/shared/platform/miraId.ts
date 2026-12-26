export const getMiraId = () => globalThis.window?.cloudAccount;
export type MiraIdApi = NonNullable<ReturnType<typeof getMiraId>>;
export type MiraIdView = Awaited<ReturnType<MiraIdApi["status"]>>;
