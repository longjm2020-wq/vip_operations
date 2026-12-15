import { Body, Controller, Get, Param, Post, Req, Res } from "@nestjs/common";
import type { Response } from "express";
import { AuthRequest, context } from "../../http.js";
import {
  cancelTaskRun,
  confirmTaskRun,
  deleteTaskSkill,
  getTaskRun,
  listTaskRuns,
  listTaskSkills,
  planUniversalTask,
  replanTaskStep,
  reportTaskStep,
  synthesizeTaskStep,
} from "./task-engine.js";

/** 小序通用任务执行引擎控制器（全部接口要求已登录且具备个人助理权限） */
@Controller("api/v1/my-workspace/assistant/task-engine")
export class AssistantTaskEngineController {
  @Get("runs")
  async runs(@Req() r: AuthRequest, @Res({ passthrough: true }) res: Response) {
    res.setHeader("Cache-Control", "private, no-store");
    return listTaskRuns(context(r));
  }

  @Get("runs/:id")
  async run(
    @Req() r: AuthRequest,
    @Param("id") id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    return getTaskRun(context(r), id);
  }

  @Post("plan")
  async plan(@Req() r: AuthRequest, @Body() input: unknown) {
    return planUniversalTask(context(r), input);
  }

  @Post("runs/:id/confirm")
  async confirm(
    @Req() r: AuthRequest,
    @Param("id") id: string,
    @Body() input: unknown,
  ) {
    return confirmTaskRun(context(r), id, input);
  }

  @Post("runs/:id/steps/:stepId/report")
  async report(
    @Req() r: AuthRequest,
    @Param("id") id: string,
    @Param("stepId") stepId: string,
    @Body() input: unknown,
  ) {
    return reportTaskStep(context(r), id, stepId, input);
  }

  @Post("runs/:id/steps/:stepId/synthesize")
  async synthesize(
    @Req() r: AuthRequest,
    @Param("id") id: string,
    @Param("stepId") stepId: string,
  ) {
    return synthesizeTaskStep(context(r), id, stepId);
  }

  @Post("runs/:id/steps/:stepId/replan")
  async replan(
    @Req() r: AuthRequest,
    @Param("id") id: string,
    @Param("stepId") stepId: string,
    @Body() input: unknown,
  ) {
    return replanTaskStep(context(r), id, stepId, input);
  }

  @Post("runs/:id/cancel")
  async cancel(@Req() r: AuthRequest, @Param("id") id: string) {
    return cancelTaskRun(context(r), id);
  }

  @Get("skills")
  async skills(@Req() r: AuthRequest, @Res({ passthrough: true }) res: Response) {
    res.setHeader("Cache-Control", "private, no-store");
    return listTaskSkills(context(r));
  }

  @Post("skills/:id/delete")
  async removeSkill(@Req() r: AuthRequest, @Param("id") id: string) {
    return deleteTaskSkill(context(r), id);
  }
}
