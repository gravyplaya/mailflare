import { appRoute } from "@/plugins/app-routes";

export const GET = appRoute("app-email", "drafts/[id]/attachments/[attachmentId]", "GET");
export const DELETE = appRoute("app-email", "drafts/[id]/attachments/[attachmentId]", "DELETE");
