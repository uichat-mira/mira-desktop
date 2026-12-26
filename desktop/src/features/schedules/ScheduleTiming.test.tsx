// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ScheduleTiming } from "./ScheduleTiming";
import { makeTiming, toTiming, type TimingDraft } from "./timing";

afterEach(cleanup);

function Fields({ draft }: { draft: TimingDraft }) {
  const [value, change] = useState(draft);
  let result: string;
  try { result = JSON.stringify(toTiming(value)); }
  catch (error) { result = (error as Error).message; }
  return <><ScheduleTiming value={value} onChange={change} /><output>{result}</output></>;
}

it("edits Friday in Shanghai and exposes Monday to Friday as a separate preset", async () => {
  const user = userEvent.setup();
  render(<Fields draft={{ ...makeTiming(), zone: "Asia/Shanghai", start: "2027-01-01T18:00" }} />);
  await user.click(screen.getByRole("combobox", { name: "重复频率" }));
  await user.click(screen.getByRole("option", { name: "每周" }));
  await user.click(screen.getByRole("button", { name: "周五" }));
  expect(screen.getByRole("status")).toHaveTextContent('"weekdays":["FR"]');
  expect(screen.getByRole("status")).toHaveTextContent("2027-01-01T18:00:00+08:00");
  await user.click(screen.getByRole("button", { name: "周一至周五" }));
  expect(screen.getByRole("status")).toHaveTextContent('"weekdays":["MO","TU","WE","TH","FR"]');
  expect(screen.queryByText(/工作日/)).toBeNull();
});

it("requires an explicit fold choice, resets it on edit and supports keyboard zone search", async () => {
  const user = userEvent.setup();
  render(<Fields draft={{ ...makeTiming(), zone: "America/New_York", start: "2027-11-07T01:30" }} />);
  expect(screen.getByRole("status")).toHaveTextContent("回拨");
  await user.click(screen.getByRole("combobox", { name: "开始时间的时差" }));
  await user.click(screen.getByRole("option", { name: /第二次/ }));
  expect(screen.getByRole("status")).toHaveTextContent("2027-11-07T01:30:00-05:00");
  fireEvent.change(screen.getByLabelText("开始时间"), { target: { value: "2027-11-07T01:35" } });
  expect(screen.getByRole("status")).toHaveTextContent("回拨");
  await user.click(screen.getByRole("button", { name: "时区" }));
  await user.type(screen.getByRole("combobox", { name: /搜索时区/ }), "Shanghai{Enter}");
  expect(screen.getByRole("status")).toHaveTextContent("2027-11-07T01:35:00+08:00");
});
