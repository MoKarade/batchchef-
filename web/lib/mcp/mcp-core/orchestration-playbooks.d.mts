export interface EcosystemPromptArg {
  readonly name: string;
  readonly description: string;
  readonly required: boolean;
}

export interface EcosystemPromptDefinition {
  readonly name: string;
  readonly description: string;
  readonly arguments: readonly EcosystemPromptArg[];
}

export interface EcosystemPromptResult {
  description: string;
  messages: Array<{
    role: 'user';
    content: {
      type: 'text';
      text: string;
    };
  }>;
}

export const ECOSYSTEM_PROMPTS: readonly EcosystemPromptDefinition[];
export function buildServerInstructions(appId?: string): string;
export function getEcosystemPrompt(
  name: string,
  rawArgs?: Record<string, unknown>,
): EcosystemPromptResult | null;
