import { createEcosystemBusClient, ecosystemProjectId } from "@/lib/db/firestore";
import { handleAiGenerate } from "@/lib/mcp/mcp-core/index.mjs";

export const dynamic = "force-dynamic";

function aiOpts() {
  const projectId = ecosystemProjectId();
  return {
    appId: "batchchef",
    projectId,
    hubProjectId: projectId,
    ownerUid: process.env.OWNER_UID?.trim(),
    ownerEmail: process.env.AUTHORIZED_EMAIL?.trim() || process.env.OWNER_EMAIL?.trim(),
    geminiApiKey: process.env.GEMINI_API_KEY?.trim(),
    busFirestore: createEcosystemBusClient(),
  };
}

export async function OPTIONS(request: Request): Promise<Response> {
  return handleAiGenerate(request, aiOpts());
}

export async function POST(request: Request): Promise<Response> {
  return handleAiGenerate(request, aiOpts());
}
