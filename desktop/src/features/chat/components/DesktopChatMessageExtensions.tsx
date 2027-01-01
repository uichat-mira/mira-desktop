"use client";

import React, {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useCallback,
  useRef,
  useState,
} from "react";
import { LoaderCircle, Volume2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { getChatMediaPreviewUrl } from "@/shared/api/thread";
import type { ChatMessage } from "@/shared/uchat/core";
import type { UChatMessageExtensionProps } from "@/shared/uchat/ui";
import { autoReadEnabled, AUTO_READ_CHANGED, REPLY_COMPLETED } from "@/shared/lib/autoRead";
import { CloudChatOutput } from "./CloudChatOutput";
import { MemoryChatOutput } from "./MemoryChatOutput";
import { ScheduleProposalOutput } from "./ScheduleProposalOutput";
import { TeamReportOutput } from "../team/BackgroundTeams";
import { SkillReportOutput } from "./SkillReportOutput";

const actionButtonClassName =
  "inline-flex h-7 w-7 items-center justify-center rounded-full border border-border/70 bg-surface-primary/92 text-text-secondary transition-colors hover:border-border hover:bg-surface-primary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20";

type ChatMediaEntry = {
  status?: "queued" | "running" | "succeeded" | "failed";
  mediaId?: string;
  errorMessage?: string;
};

type Playback = { id: string; playing: boolean; error?: string };

const DesktopChatMediaContext = createContext<{
  playback: Playback | null;
  toggle(message: ChatMessage): void;
} | null>(null);

const audioEntry = (message: ChatMessage) =>
  (message.metadata?.media as { tts?: ChatMediaEntry } | undefined)?.tts;

export function DesktopChatMessageExtensionsProvider({
  children, threadId, onRequestTts,
}: {
  children: React.ReactNode;
  threadId: string | null;
  onRequestTts: (message: ChatMessage) => Promise<string>;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const current = useRef<{ id: string; automatic: boolean; url?: string } | null>(null);
  const [playback, setPlayback] = useState<Playback | null>(null);
  const pending = useRef(new Map<string, Promise<string>>());
  const session = useMemo(() => ({
    attached: new Map<string, string>(),
    spoken: new Set<string>(),
  }), [threadId]);

  const stop = useCallback(() => {
    const previous = current.current;
    current.current = null;
    const player = audio.current;
    if (player && previous?.url) {
      player.onended = player.onerror = null;
      player.pause();
      player.removeAttribute("src");
      revokeObjectUrl(previous.url);
    }
    setPlayback(null);
  }, []);

  useLayoutEffect(() => stop, [threadId, stop]);

  const play = useCallback(async (message: ChatMessage, automatic: boolean) => {
    if (!threadId || message.threadId !== threadId || !audio.current) return;
    const id = message.id;
    if (automatic && (session.spoken.has(id) || !autoReadEnabled())) return;
    session.spoken.add(id);
    const same = current.current?.id === id;
    stop();
    if (same) return;
    const player = audio.current;
    const ticket = { id, automatic, url: undefined as string | undefined };
    current.current = ticket;
    setPlayback({ id, playing: false });
    const fail = (error: string) => {
      if (current.current !== ticket) return;
      stop();
      setPlayback({ id, playing: false, error });
    };
    try {
      const saved = audioEntry(message);
      const key = JSON.stringify([threadId, id]);
      let mediaId = saved?.status === "succeeded" ? saved.mediaId : session.attached.get(id);
      if (saved?.mediaId) session.attached.delete(id);
      if (!mediaId) {
        // Reuse synthesis across stop/replay while thread metadata is catching up.
        let task = pending.current.get(key);
        if (!task) {
          task = onRequestTts(message).finally(() => pending.current.delete(key));
          pending.current.set(key, task);
        }
        mediaId = await task;
        session.attached.set(id, mediaId);
      }
      if (current.current !== ticket) return;
      const url = await getChatMediaPreviewUrl(threadId, mediaId);
      if (current.current !== ticket) return revokeObjectUrl(url);
      ticket.url = url;
      player.onended = () => { if (current.current === ticket) stop(); };
      player.onerror = () => fail(player.error?.message || "Audio unavailable");
      player.src = url;
      await player.play();
      if (current.current === ticket) setPlayback({ id, playing: true });
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
  }, [threadId, onRequestTts, stop, session]);

  useLayoutEffect(() => {
    const completed = (event: Event) => {
      const reply = (event as CustomEvent<ChatMessage>).detail;
      if (!document.hidden && !audioEntry(reply)?.mediaId) void play(reply, true);
    };
    const sync = () => {
      if (current.current?.automatic && (document.hidden || !autoReadEnabled())) stop();
    };
    document.addEventListener("visibilitychange", sync);
    window.addEventListener(REPLY_COMPLETED, completed);
    window.addEventListener(AUTO_READ_CHANGED, sync);
    window.addEventListener("storage", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener(REPLY_COMPLETED, completed);
      window.removeEventListener(AUTO_READ_CHANGED, sync);
      window.removeEventListener("storage", sync);
    };
  }, [play, stop]);

  const value = useMemo(() => ({
    playback,
    toggle: (message: ChatMessage) => void play(message, false),
  }), [playback, play]);

  return (
    <DesktopChatMediaContext.Provider value={value}>
      <audio ref={audio} preload="none" />
      {children}
    </DesktopChatMediaContext.Provider>
  );
}

const useDesktopChatMedia = () => {
  const value = useContext(DesktopChatMediaContext);
  if (!value) {
    throw new Error(
      "DesktopChatMessageExtensions requires DesktopChatMessageExtensionsProvider",
    );
  }
  return value;
};

const revokeObjectUrl = (value: string | null) => {
  if (value && typeof URL.revokeObjectURL === "function") {
    URL.revokeObjectURL(value);
  }
};

function ChatMediaOutput({
  message,
  onPreviewImage,
}: Pick<UChatMessageExtensionProps, "message" | "onPreviewImage">) {
  const { t } = useTranslation();
  const media = message.metadata?.media as
    | { image?: ChatMediaEntry; tts?: ChatMediaEntry }
    | undefined;
  const image = media?.image;
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [imageLoading, setImageLoading] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);

  useEffect(() => {
    let disposed = false;
    let objectUrl: string | null = null;
    setImageUrl(null);
    setImageError(null);
    if (image?.status === "succeeded" && image.mediaId) {
      setImageLoading(true);
      void getChatMediaPreviewUrl(message.threadId, image.mediaId)
        .then((url) => {
          if (disposed) revokeObjectUrl(url);
          else {
            objectUrl = url;
            setImageUrl(url);
          }
        })
        .catch((error) => {
          if (!disposed) {
            setImageError(
              error instanceof Error
                ? error.message
                : t("chat.thread.media.loadFailed"),
            );
          }
        })
        .finally(() => {
          if (!disposed) setImageLoading(false);
        });
    } else {
      setImageLoading(false);
    }
    return () => {
      disposed = true;
      revokeObjectUrl(objectUrl);
    };
  }, [image?.mediaId, image?.status, message.threadId, t]);

  if (!image) return null;

  return (
    <div className="mt-3 space-y-2">
      {image.status === "queued" ||
      image.status === "running" ||
      imageLoading ? (
        <div className="inline-flex items-center gap-2 text-xs text-text-secondary">
          <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
          {t("chat.thread.media.imageGenerating")}
        </div>
      ) : null}
      {image.status === "failed" || imageError ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-danger-text">
          <span>
            {t("chat.thread.media.imageFailed")}: {image.errorMessage ?? imageError}
          </span>
        </div>
      ) : null}
      {imageUrl ? (
        <button
          type="button"
          className="block max-w-[min(100%,22rem)] overflow-hidden rounded-[14px] border border-border/70"
          onClick={() => onPreviewImage(imageUrl)}
          aria-label={t("chat.thread.media.previewImage")}
        >
          <img
            src={imageUrl}
            alt={t("chat.thread.media.generatedImage")}
            className="block max-h-[18rem] w-full object-contain"
          />
        </button>
      ) : null}
    </div>
  );
}

function ChatMediaAudioAction({ message }: { message: ChatMessage }) {
  const { t } = useTranslation();
  const { playback, toggle } = useDesktopChatMedia();
  const state = playback?.id === message.id ? playback : null;
  const active = state !== null && !state.error;
  const label = t(active ? "chat.thread.media.stopAudio" : "chat.thread.media.playAudio");
  const tts = audioEntry(message);
  const error = state?.error ?? (!active && tts?.status === "failed" ? tts.errorMessage : null);
  return (
    <span className="inline-flex items-center gap-1">
      <button
        type="button"
        className={actionButtonClassName}
        onClick={() => toggle(message)}
        aria-label={label}
        title={label}
      >
        {active && !state?.playing ? (
          <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
        ) : state?.playing ? (
          <span
            className="relative inline-flex h-3.5 w-3.5 items-center justify-center text-primary"
            data-testid="chat-media-audio-playing"
            aria-hidden="true"
          >
            <span className="absolute inset-0 rounded-full bg-primary/15 motion-safe:animate-ping" />
            <Volume2 className="relative h-3.5 w-3.5 motion-safe:animate-pulse" />
          </span>
        ) : (
          <Volume2 className="h-3.5 w-3.5" />
        )}
      </button>
      {error && <span role="alert" className="text-xs text-danger-text">
        {t("chat.thread.media.audioPlayFailed")}: {error}
      </span>}
    </span>
  );
}

export function DesktopChatMessageExtensions({
  message,
  placement,
  copyText,
  onRequestLayout,
  onPreviewImage,
}: UChatMessageExtensionProps) {
  if (placement === "content") {
    return (
      <>
        <ChatMediaOutput
          message={message}
          onPreviewImage={onPreviewImage}
        />
        <SkillReportOutput message={message} />
        <TeamReportOutput message={message} onRequestLayout={onRequestLayout} />
        <ScheduleProposalOutput message={message} />
        <CloudChatOutput message={message} copyText={copyText} onRequestLayout={onRequestLayout} />
        <MemoryChatOutput message={message} onRequestLayout={onRequestLayout} />
      </>
    );
  }

  return (
    <>
      <ChatMediaAudioAction message={message} />
    </>
  );
}
