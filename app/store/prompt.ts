import Fuse from "fuse.js";
import { nanoid } from "nanoid";
import { StoreKey } from "../constant";
import { getLang } from "../locales";
import { createPersistStore } from "../utils/store";

export interface Prompt {
  id: string;
  isUser?: boolean;
  title: string;
  content: string;
  createdAt: number;
}

export const NEW_PROMPT_DRAFT = "new-prompt";
export type PromptDraft = Pick<Prompt, "title" | "content">;

export const SearchService = {
  ready: false,
  builtinEngine: new Fuse<Prompt>([], { keys: ["title"] }),
  userEngine: new Fuse<Prompt>([], { keys: ["title"] }),
  count: {
    builtin: 0,
  },
  allPrompts: [] as Prompt[],
  builtinPrompts: [] as Prompt[],

  init(builtinPrompts: Prompt[], userPrompts: Prompt[]) {
    if (this.ready) {
      return;
    }
    this.allPrompts = userPrompts.concat(builtinPrompts);
    this.builtinPrompts = builtinPrompts.slice();
    this.builtinEngine.setCollection(builtinPrompts);
    this.userEngine.setCollection(userPrompts);
    this.ready = true;
  },

  remove(id: string) {
    this.userEngine.remove((doc) => doc.id === id);
  },

  add(prompt: Prompt) {
    this.userEngine.add(prompt);
  },

  search(text: string) {
    const userResults = this.userEngine.search(text);
    const builtinResults = this.builtinEngine.search(text);
    return userResults.concat(builtinResults).map((v) => v.item);
  },
};

export const usePromptStore = createPersistStore(
  {
    counter: 0,
    favorites: [] as string[],
    drafts: {} as Record<string, PromptDraft>,
    prompts: {} as Record<string, Prompt>,
  },

  (set, get) => ({
    toggleFavorite(id: string) {
      const favorites = get().favorites;
      set({
        favorites: favorites.includes(id)
          ? favorites.filter((item) => item !== id)
          : [id, ...favorites],
      });
    },

    setDraft(id: string, draft?: PromptDraft) {
      const drafts = { ...get().drafts };
      if (draft) drafts[id] = draft;
      else delete drafts[id];
      set({ drafts });
    },

    add(prompt: PromptDraft) {
      const item = {
        ...prompt,
        id: nanoid(),
        isUser: true,
        createdAt: Date.now(),
      };
      SearchService.add(item);
      set({ prompts: { ...get().prompts, [item.id]: item } });
      return item.id;
    },

    restore(prompt: Prompt, favorite: boolean, draft?: PromptDraft) {
      if (get().prompts[prompt.id]) return;
      SearchService.add(prompt);
      set({
        prompts: { ...get().prompts, [prompt.id]: prompt },
        favorites: favorite ? [prompt.id, ...get().favorites] : get().favorites,
        drafts: draft ? { ...get().drafts, [prompt.id]: draft } : get().drafts,
      });
    },

    get(id: string) {
      const targetPrompt = get().prompts[id];

      if (!targetPrompt) {
        return SearchService.builtinPrompts.find((v) => v.id === id);
      }

      return targetPrompt;
    },

    remove(id: string) {
      const prompts = { ...get().prompts };
      const drafts = { ...get().drafts };
      delete drafts[id];
      delete prompts[id];

      Object.entries(prompts).some(([key, prompt]) => {
        if (prompt.id === id) {
          delete prompts[key];
          return true;
        }
        return false;
      });

      SearchService.remove(id);

      set(() => ({
        prompts,
        counter: get().counter + 1,
        drafts,
        favorites: get().favorites.filter((item) => item !== id),
      }));
    },

    getUserPrompts() {
      const userPrompts = Object.values(get().prompts ?? {});
      userPrompts.sort((a, b) =>
        b.id && a.id ? b.createdAt - a.createdAt : 0,
      );
      return userPrompts;
    },

    updatePrompt(id: string, updater: (prompt: Prompt) => void) {
      const current = get().prompts[id];
      if (!current) return;
      const prompt = { ...current };
      updater(prompt);
      SearchService.remove(id);
      SearchService.add(prompt);
      set({ prompts: { ...get().prompts, [id]: prompt } });
    },

    search(text: string) {
      const results = text
        ? SearchService.search(text)
        : this.getUserPrompts().concat(SearchService.builtinPrompts);
      const favorites = new Set(get().favorites);
      return favorites.size
        ? results.sort(
            (a, b) => Number(favorites.has(b.id)) - Number(favorites.has(a.id)),
          )
        : results;
    },
  }),
  {
    name: StoreKey.Prompt,
    version: 3,

    migrate(state, version) {
      const newState = JSON.parse(JSON.stringify(state)) as {
        prompts: Record<string, Prompt>;
      };

      if (version < 3) {
        newState.prompts = Object.fromEntries(
          Object.values(newState.prompts).map((p) => {
            const id = nanoid();
            return [id, { ...p, id }];
          }),
        );
      }

      return newState as any;
    },

    onRehydrateStorage(state) {
      // Skip store rehydration on server side
      if (typeof window === "undefined") {
        return;
      }

      const PROMPT_URL = "./prompts.json";

      type PromptList = Array<[string, string]>;

      fetch(PROMPT_URL)
        .then((res) => res.json())
        .then((res) => {
          let fetchPrompts = ["en", "tw", "cn"];
          if (getLang() === "cn") {
            fetchPrompts = fetchPrompts.reverse();
          }
          const builtinPrompts = fetchPrompts.map((lang) => {
            const promptList: PromptList = res[lang] ?? [];
            return promptList.map(
              ([title, content], index) =>
                ({
                  id: `builtin:${lang}:${index}:${title}`,
                  title,
                  content,
                  createdAt: Date.now(),
                }) as Prompt,
            );
          });

          const userPrompts = usePromptStore.getState().getUserPrompts() ?? [];

          const allPromptsForSearch = builtinPrompts
            .reduce((pre, cur) => pre.concat(cur), [])
            .filter((v) => !!v.title && !!v.content);
          SearchService.count.builtin = allPromptsForSearch.length;
          SearchService.init(allPromptsForSearch, userPrompts);
          usePromptStore.setState((state) => ({ counter: state.counter + 1 }));
        })
        .catch(() => {
          console.warn("[Prompts] Failed to load built-in prompts.");
        });
    },
  },
);
