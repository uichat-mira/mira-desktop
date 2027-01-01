import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { QRCodeSVG } from "qrcode.react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { TextInput } from "@/shared/ui/Input";
import { Modal } from "@/shared/ui/Modal";
import { message } from "@/shared/ui/Message";
import { cancelWeixinQr, pollWeixinQr, requestWeixinQr, type WeixinPeer } from "@/shared/api/weixin";

type ScanState = "loading" | "waiting" | "scanned" | "verify_code" | "checking" | "expired" | "already_bound" | "failed";

export function WeixinScan({ replace, onConfirmed, onClose }: {
  replace?: string;
  onConfirmed: (peer: WeixinPeer) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<ScanState>("loading");
  const [qr, setQr] = useState("");
  const [pin, setPin] = useState("");
  const [revision, setRevision] = useState(0);
  const verify = useRef<((pin: string) => void) | null>(null);
  const cancel = useRef<(() => Promise<boolean>) | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let session = "";
    let timer: ReturnType<typeof setTimeout>;
    let expiry: ReturnType<typeof setTimeout>;
    const revoke = async (id: string) => {
      try {
        return (await cancelWeixinQr(id)).cancelled;
      } catch {
        message.error(t("channelsPage.cancelFailed"));
        return false;
      }
    };
    const stop = async () => {
      clearTimeout(timer);
      clearTimeout(expiry);
      controller.abort();
      const id = session;
      session = "";
      return !id || revoke(id);
    };
    cancel.current = stop;
    const fail = () => {
      if (!signal.aborted) setState("failed");
    };
    const poll = async (code?: string) => {
      try {
        const result = await pollWeixinQr(session, code, signal);
        if (signal.aborted) return;
        if (result.status === "confirmed") {
          session = "";
          onConfirmed(result);
          return;
        }
        setState(result.status);
        if (result.status === "waiting" || result.status === "scanned") {
          timer = setTimeout(() => void poll(), 1000);
        } else if (result.status !== "verify_code") {
          session = "";
          clearTimeout(expiry);
        }
      } catch {
        fail();
      }
    };
    verify.current = code => {
      setState("checking");
      setPin("");
      void poll(code);
    };
    async function start() {
      try {
        const result = await requestWeixinQr(replace);
        if (signal.aborted) {
          await revoke(result.sessionId);
          return;
        }
        session = result.sessionId;
        setQr(result.qrContent);
        setState("waiting");
        expiry = setTimeout(() => {
          setState("expired");
          void stop();
        }, Math.max(0, result.expiresAt - Date.now()));
        void poll();
      } catch {
        fail();
      }
    }
    timer = setTimeout(() => void start(), 0);
    return () => { void stop(); };
  }, [replace, revision, onConfirmed, t]);

  async function refresh() {
    setRefreshing(true);
    const cancelled = await cancel.current?.();
    if (!cancelled) {
      onClose();
      return;
    }
    setPin("");
    setQr("");
    setState("loading");
    setRevision(n => n + 1);
    setRefreshing(false);
  }

  return <Modal open footer={null} width={400} title={t("channelsPage.scan")} onClose={onClose}>
    <div className="flex flex-col items-center gap-4 text-center">
      {replace && <p className="break-all text-xs text-warning">{t("channelsPage.replaceHint", { bot: replace })}</p>}
      {qr && (state === "waiting" || state === "scanned") && (
        <QRCodeSVG value={qr} size={208} marginSize={4} title={t("channelsPage.qr")} />
      )}
      <p role="status" className="text-sm text-text-secondary">{t("channelsPage.scanState." + state)}</p>
      {state === "verify_code" && <form className="flex w-full items-center gap-2" onSubmit={e => {
        e.preventDefault();
        if (/^\d{4,10}$/.test(pin)) verify.current?.(pin);
      }}>
        <TextInput autoFocus ariaLabel={t("channelsPage.pin")} placeholder={t("channelsPage.pin")}
          value={pin} onChange={value => setPin(value.replace(/\D/g, "").slice(0, 10))} />
        <Button variant="primary" type="submit" disabled={pin.length < 4}>{t("channelsPage.verify")}</Button>
      </form>}
      <Button variant="ghost" size="sm" onClick={refresh} disabled={refreshing || state === "loading" || state === "checking"}>
        <RefreshCw className="size-4" />{t("channelsPage.refreshQr")}
      </Button>
    </div>
  </Modal>;
}
