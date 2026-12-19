/**
 * The client's copy of Homebase. It is files on the host that agents edit, so it is read again
 * whenever it is about to be looked at; what was read last shows meanwhile.
 */
import type { Homebase, Project } from "../shared/rpc.ts";
import { createStore, errorText } from "./store.ts";

export interface HomebasePorts {
  get: () => Promise<Homebase>;
  setUp: () => Promise<Homebase>;
  createProject: (input: { name: string; purpose: string }) => Promise<Project>;
}

export interface HomebaseState {
  /** Undefined until it is first read. */
  homebase?: Homebase;
  /** Why the last read failed. */
  error?: string;
}

export function createHomebase(ports: HomebasePorts) {
  const store = createStore<HomebaseState>({});
  let latest = 0;
  const read = async (from: () => Promise<Homebase>) => {
    const mine = ++latest;
    try {
      const homebase = await from();
      // A slower, older read never replaces a newer one.
      if (mine === latest) store.set({ homebase });
    } catch (error) {
      if (mine === latest) store.set({ ...store.get(), error: errorText(error) });
      throw error;
    }
  };
  return {
    get: store.get,
    listen: store.listen,
    refresh: () => read(ports.get).catch(() => undefined),
    setUp: () => read(ports.setUp),
    async create(input: { name: string; purpose: string }) {
      const project = await ports.createProject(input);
      await read(ports.get).catch(() => undefined);
      return project;
    },
  };
}

export type HomebaseStore = ReturnType<typeof createHomebase>;
