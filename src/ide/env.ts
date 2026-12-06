import { getState } from "../state/store";

export interface IdeInfo {
  port: number;
  token: string;
}

let info: IdeInfo | null = null;

export const getIdeInfo = () => info;
export const setIdeInfo = (next: IdeInfo | null) => {
  info = next;
};
export const ideActive = () => !!info;
/** Variabel lingkungan untuk terminal: `claude` di dalamnya otomatis tersambung ke editor. */
export const ideEnv = (): Record<string, string> => (info && getState().settings.ideIntegration ? { CLAUDE_CODE_SSE_PORT: String(info.port), ENABLE_IDE_INTEGRATION: "true" } : {});
