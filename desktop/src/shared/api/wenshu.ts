import { get, post, put } from "../lib/request";

type Access = { state: string; agentEnabled: boolean };
const endpoint = "/wenshu/agent";
export const getWenshuAgent = () => get<Access>(endpoint);
export const checkWenshuAgent = () => post<Access>(endpoint + "/check");
export const installWenshu = () =>
  post<Access>(endpoint + "/install", undefined, { timeout: 630000 });
export const setWenshuAgent = (agentEnabled: boolean) =>
  put<Access>(endpoint, { agentEnabled });
