import { Controller, Get, Req, Res } from "@nestjs/common";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Response } from "express";
import { AuthRequest } from "./http.js";
import type { Actor } from "./core.js";
import { canUsePersonalAssistant } from "../../../packages/contracts/src/personal-assistant.js";

export const manualPermissions: Record<string, string | null> = {
  "36-aigc": "aigc.use",
  "00-start": null,
  "01-sheet": null,
  "02-products": "product.read",
  "03-skus": "product.read",
  "04-inventory": "inventory.read",
  "10-sop": "project.read",
  "11-projects": "project.read",
  "14-mappings": "product.read",
  "16-users": "user.read",
  "17-roles": "role.read",
  "18-audit": "audit.read",
  "19-vip": "vip.settings",
  "27-style-selections": "selection.read",
  "28-project-tables": "project.read",
  "30-compass-analytics": "analytics.read",
  "31-ai-settings": "analytics.manage",
  "32-personal-workspace": null,
  "33-competitor-analysis": "analytics.read",
  "34-jushuitan-products": "product.read",
  "35-vip-product-registration": "product.read",
  "37-image-batch-naming": null,
  "38-jushuitan-inventory": "inventory.read",
  "39-assistant-desktop": null,
  "40-assistant-team": null,
  "41-assistant-employees": null,
  "42-product-operating-decisions": "product.read",
  "43-agentai-audio": "analytics.manage",
  "44-workspace-knowledge": null,
  "45-commerce-video": "aigc.use",
  "46-assistant-goals": null,
};
export function canReadManual(
  actor: Actor,
  id: string,
  permission: string | null,
) {
  return (
    (!permission || actor.permissions.includes(permission)) &&
    (![
      "39-assistant-desktop",
      "40-assistant-team",
      "41-assistant-employees",
      "44-workspace-knowledge",
      "46-assistant-goals",
    ].includes(id) ||
      canUsePersonalAssistant(actor)) &&
    (id !== "37-image-batch-naming" ||
      ["product.read", "selection.read", "project.read"].some((value) =>
        actor.permissions.includes(value),
      )) &&
    (id !== "45-commerce-video" || actor.permissions.includes("product.read")) &&
    (!["31-ai-settings", "43-agentai-audio"].includes(id) ||
      !!actor.roleCodes?.includes("SUPER_ADMIN"))
  );
}
@Controller("api/v1/help")
export class ManualController {
  @Get()
  async list(
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    response.setHeader("Cache-Control", "private, no-store");
    return Promise.all(
      Object.entries(manualPermissions)
        .filter(([id, permission]) =>
          canReadManual(request.actor, id, permission),
        )
        .map(async ([id]) => {
          const text = await readFile(
            resolve("docs/manual", `${id}.md`),
            "utf8",
          );
          return {
            id: `${id}.md`,
            title: text.split(/\r?\n/)[0].replace(/^# /, ""),
            text,
          };
        }),
    );
  }
}
