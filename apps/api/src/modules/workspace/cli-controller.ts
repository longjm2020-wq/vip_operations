import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import { Response } from "express";
import { cliCommandRegistry } from "../../../../../packages/contracts/src/workspace-cli.js";
import { AuthRequest, context } from "../../http.js";
import { requireAssistant } from "./assistant-memory.js";
import {
  createWorkspaceGrantFromPick,
  executeWorkspaceCliCommand,
  listCliExecutions,
  listWorkspaceGrants,
  revokeWorkspaceGrant,
} from "./cli-gateway.js";
import {
  commercialPipelineRegistry,
  launchCommercialPipeline,
} from "./commercial-pipelines.js";

@Controller("api/v1/my-workspace/assistant/cli")
export class AssistantCliController {
  @Get("registry")
  registry(
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    requireAssistant(context(r));
    res.setHeader("Cache-Control", "private, no-store");
    return cliCommandRegistry;
  }

  @Post("execute")
  execute(
    @Req() r: AuthRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    return executeWorkspaceCliCommand(context(r), body, {
      callerType: "web_cli",
    });
  }

  @Get("grants")
  grants(
    @Req() r: AuthRequest,
    @Query("deviceId") deviceId: string | undefined,
    @Query("includeRevoked") includeRevoked: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    return listWorkspaceGrants(context(r), {
      deviceId: deviceId?.trim() || undefined,
      includeRevoked: includeRevoked === "true",
    });
  }

  @Post("grants")
  createGrant(
    @Req() r: AuthRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    return createWorkspaceGrantFromPick(context(r), body);
  }

  @Post("grants/:id/revoke")
  revokeGrant(
    @Req() r: AuthRequest,
    @Param("id") id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    return revokeWorkspaceGrant(context(r), id);
  }

  @Get("executions")
  executions(
    @Req() r: AuthRequest,
    @Query("limit") limit: string | undefined,
    @Query("callerType") callerType: string | undefined,
    @Query("commandId") commandId: string | undefined,
    @Query("status") status: string | undefined,
    @Query("teamRunId") teamRunId: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    const parsedLimit = Number(limit ?? 30);
    return listCliExecutions(context(r), {
      limit: Number.isFinite(parsedLimit) ? parsedLimit : 30,
      callerType: callerType?.trim() || undefined,
      commandId: commandId?.trim() || undefined,
      status: status?.trim() || undefined,
      teamRunId: teamRunId?.trim() || undefined,
    });
  }

  @Get("pipelines")
  pipelines(
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    requireAssistant(context(r));
    res.setHeader("Cache-Control", "private, no-store");
    return commercialPipelineRegistry;
  }

  @Post("pipelines/launch")
  launchPipeline(
    @Req() r: AuthRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    return launchCommercialPipeline(context(r), body);
  }
}
