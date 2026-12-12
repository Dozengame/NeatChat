"use client";

import { Analytics } from "@vercel/analytics/react";
import { useEffect } from "react";
import { useChatStore } from "../store/chat";
import { useAccessStore } from "../store/access";
import { isOpenAIImageGenerationModelConfig } from "../utils/openai-image";

import { Home } from "./home";

function useAppBootstrap() {
  const chatStoreHydrated = useChatStore((state) => state._hasHydrated);

  useEffect(() => {
    const accessStore = useAccessStore.getState();
    accessStore.fetch();
    if (accessStore.needCode && accessStore.hasValidAccessCode()) {
      void accessStore.validateAccessCode();
    }
  }, []);

  useEffect(() => {
    if (!chatStoreHydrated) return;
    const store = useChatStore.getState();
    // Resume only the image task reloaded in this tab. A fresh tab keeps
    // the ordinary new-chat landing page, even when another tab is editing.
    const key = "neatchat:reload-image-session";
    let previous: string | null = null;
    try {
      if (
        (
          performance.getEntriesByType?.("navigation")[0] as
            | PerformanceNavigationTiming
            | undefined
        )?.type === "reload"
      ) {
        previous = sessionStorage.getItem(key);
      }
    } catch {
      /* Storage may be blocked. Open a new chat. */
    }
    const index = store.sessions.findIndex(
      (s) =>
        s.id === previous &&
        !s.archived &&
        isOpenAIImageGenerationModelConfig(s.mask.modelConfig),
    );
    if (index >= 0) store.selectSession(index);
    else store.newSession();
    const remember = () => {
      const current = useChatStore.getState().currentSession();
      try {
        if (
          current.messages.length &&
          isOpenAIImageGenerationModelConfig(current.mask.modelConfig)
        )
          sessionStorage.setItem(key, current.id);
        else sessionStorage.removeItem(key);
      } catch {
        /* The stored conversation remains available in history. */
      }
    };
    window.addEventListener("pagehide", remember);
    return () => window.removeEventListener("pagehide", remember);
  }, [chatStoreHydrated]);

  return chatStoreHydrated;
}

export function AppPage(props: { isVercel?: boolean }) {
  const ready = useAppBootstrap();
  const failed = useChatStore((state) => state.chatLoadFailed);
  return (
    <>
      <Home chatReady={ready} chatLoadFailed={failed} />
      {props.isVercel && (
        <>
          <Analytics />
        </>
      )}
    </>
  );
}
