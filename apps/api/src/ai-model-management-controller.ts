import {
  readBailianChat,
  saveBailianChat,
  syncBailianChatModels,
  testBailianChat,
} from "./modules/workspace/bailian-chat.js";
import { requireAIConfiguration } from "./modules/analytics/ai.js";
import { readOpenRouterModels } from "./modules/workspace/agent-models.js";
import { Controller, Get, Post, Body, Param, Query, Req, Res } from "@nestjs/common";
import type { Response } from "express";
import { AuthRequest, context, Permission } from "./http.js";
import {
  aiModelManagement,
  readAssistantPickerManagement,
  saveAiFeatureModel,
  saveAiFeatureModelsBatch,
  saveAssistantPickerManagement,
} from "./ai-model-management.js";
import {
  readAgentAi,
  saveAgentAi,
  syncAgentAiModels,
  testAgentAiModel,
  refreshAgentAiPrices,
} from "./modules/workspace/agentai-connection.js";
import {
  readRunware,
  saveRunware,
  syncRunwareModels,
  testRunwareModel,
} from "./modules/workspace/runware-connection.js";
import {
  readSanbao,
  saveSanbao,
  syncSanbaoModels,
} from "./modules/workspace/sanbao-connection.js";
import {
  applySmartAllocations,
  deleteRelayStation,
  probeAllRelayStationModels,
  probeRelayStationModel,
  readSmartModelsOverview,
  saveRelayStation,
  saveSmartModelPolicy,
  setRelayStationAsPrimaryChat,
  syncAllModelCatalogs,
  syncRelayStation,
} from "./modules/workspace/smart-models.js";
import { testAiHubMixDecisionRoute } from "./modules/workspace/decision-router.js";
import { readAiDailyUsageOverview } from "./ai-daily-usage.js";

@Controller("api/v1/ai-model-management")
export class AiModelManagementController {
  @Get("smart") @Permission("analytics.manage") readSmart(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    return readSmartModelsOverview(context(req));
  }
  @Post("smart/policy") @Permission("analytics.manage") saveSmartPolicy(
    @Req() req: AuthRequest,
    @Body() body: unknown,
  ) {
    return saveSmartModelPolicy(context(req), body);
  }
  @Post("smart/stations") @Permission("analytics.manage") saveSmartStation(
    @Req() req: AuthRequest,
    @Body() body: unknown,
  ) {
    return saveRelayStation(context(req), body);
  }
  @Post("smart/stations/:id/sync") @Permission("analytics.manage") syncSmartStation(
    @Req() req: AuthRequest,
    @Param("id") id: string,
  ) {
    return syncRelayStation(context(req), id);
  }
  @Post("smart/sync-all") @Permission("analytics.manage") syncAllSmart(
    @Req() req: AuthRequest,
  ) {
    return syncAllModelCatalogs(context(req));
  }
  @Post("smart/stations/:id/probe") @Permission("analytics.manage") probeSmartStation(
    @Req() req: AuthRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return probeRelayStationModel(context(req), id, body);
  }
  @Post("smart/stations/:id/probe-all") @Permission("analytics.manage") probeAllSmartStation(
    @Req() req: AuthRequest,
    @Param("id") id: string,
  ) {
    return probeAllRelayStationModels(context(req), id);
  }
  @Post("smart/stations/:id/set-primary") @Permission("analytics.manage") setPrimarySmartStation(
    @Req() req: AuthRequest,
    @Param("id") id: string,
  ) {
    return setRelayStationAsPrimaryChat(context(req), id);
  }
  @Post("smart/stations/:id/delete") @Permission("analytics.manage") deleteSmartStation(
    @Req() req: AuthRequest,
    @Param("id") id: string,
  ) {
    return deleteRelayStation(context(req), id);
  }
  @Post("smart/apply") @Permission("analytics.manage") applySmart(
    @Req() req: AuthRequest,
    @Body() body: unknown,
  ) {
    return applySmartAllocations(context(req), body);
  }
  @Post("smart/decision-route") @Permission("analytics.manage") testDecisionRoute(
    @Req() req: AuthRequest,
    @Body() body: unknown,
  ) {
    return testAiHubMixDecisionRoute(context(req), body);
  }
  @Get("agentai") @Permission("analytics.manage") readAgentAi(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    return readAgentAi(context(req));
  }
  @Post("agentai") @Permission("analytics.manage") saveAgentAi(
    @Req() req: AuthRequest,
    @Body() body: unknown,
  ) {
    return saveAgentAi(context(req), body);
  }
  @Post("agentai/sync") @Permission("analytics.manage") syncAgentAi(
    @Req() req: AuthRequest,
  ) {
    return syncAgentAiModels(context(req));
  }
  @Post("agentai/test") @Permission("analytics.manage") testAgentAi(
    @Req() req: AuthRequest,
    @Body() body: unknown,
  ) {
    return testAgentAiModel(context(req), body);
  }
  @Post("agentai/prices") @Permission("analytics.manage") pricesAgentAi(
    @Req() req: AuthRequest,
  ) {
    return refreshAgentAiPrices(context(req));
  }
  @Get("openrouter/models") @Permission("analytics.manage") openrouterModels(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    requireAIConfiguration(context(req));
    return readOpenRouterModels();
  }
  @Post("openrouter/sync") @Permission("analytics.manage") syncOpenrouter(
    @Req() req: AuthRequest,
  ) {
    requireAIConfiguration(context(req));
    return readOpenRouterModels({ forceRefresh: true });
  }
  @Get("bailian-chat") @Permission("analytics.manage") readBailian(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    return readBailianChat(context(req));
  }
  @Post("bailian-chat") @Permission("analytics.manage") saveBailian(
    @Req() req: AuthRequest,
    @Body() body: unknown,
  ) {
    return saveBailianChat(context(req), body);
  }
  @Post("bailian-chat/sync") @Permission("analytics.manage") syncBailian(
    @Req() req: AuthRequest,
  ) {
    return syncBailianChatModels(context(req));
  }
  @Post("bailian-chat/test") @Permission("analytics.manage") testBailian(
    @Req() req: AuthRequest,
    @Body() body?: unknown,
  ) {
    return testBailianChat(context(req), body);
  }
  @Get("runware") @Permission("analytics.manage") readRunware(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    return readRunware(context(req));
  }
  @Post("runware") @Permission("analytics.manage") saveRunware(
    @Req() req: AuthRequest,
    @Body() body: unknown,
  ) {
    return saveRunware(context(req), body);
  }
  @Post("runware/sync") @Permission("analytics.manage") syncRunware(
    @Req() req: AuthRequest,
  ) {
    return syncRunwareModels(context(req));
  }
  @Post("runware/test") @Permission("analytics.manage") testRunware(
    @Req() req: AuthRequest,
    @Body() body: unknown,
  ) {
    return testRunwareModel(context(req), body);
  }
  @Get("sanbao") @Permission("analytics.manage") readSanbao(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    return readSanbao(context(req));
  }
  @Post("sanbao") @Permission("analytics.manage") saveSanbao(
    @Req() req: AuthRequest,
    @Body() body: unknown,
  ) {
    return saveSanbao(context(req), body);
  }
  @Post("sanbao/sync") @Permission("analytics.manage") syncSanbao(
    @Req() req: AuthRequest,
  ) {
    return syncSanbaoModels(context(req));
  }
  @Get("assistant-picker") @Permission("analytics.manage") readAssistantPicker(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    return readAssistantPickerManagement(context(req));
  }
  @Post("assistant-picker") @Permission("analytics.manage") saveAssistantPicker(
    @Req() req: AuthRequest,
    @Body() body: unknown,
  ) {
    return saveAssistantPickerManagement(context(req), body);
  }
  @Get("daily-usage") @Permission("analytics.manage") readDailyUsage(
    @Req() req: AuthRequest,
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    requireAIConfiguration(context(req));
    return readAiDailyUsageOverview({
      days: query.days,
      channel: query.channel,
      model: query.model,
    });
  }
  @Get() @Permission("analytics.manage") read(
    @Req() req: AuthRequest,
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    return aiModelManagement(context(req), query);
  }
  @Post() @Permission("analytics.manage") save(
    @Req() req: AuthRequest,
    @Body() body: unknown,
  ) {
    return saveAiFeatureModel(context(req), body);
  }
  @Post("batch") @Permission("analytics.manage") saveBatch(
    @Req() req: AuthRequest,
    @Body() body: unknown,
  ) {
    return saveAiFeatureModelsBatch(context(req), body);
  }
}
