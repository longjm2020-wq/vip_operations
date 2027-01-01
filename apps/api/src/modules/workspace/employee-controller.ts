import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  Res,
  Header,
} from "@nestjs/common";
import type { Response } from "express";
import { AuthRequest, Public, context } from "../../http.js";
import { readSignedTeamVideoRef } from "./team-video.js";
import {
  readEmployeeSkillDocuments,
  applyEmployeeSkillDocuments,
} from "./employee-skills.js";
import {
  addEmployeeLessonManual,
  deleteEmployeeLesson,
  toggleEmployeeLessonPin,
} from "./employee-cultivation.js";
import {
  addEmployeeLocalSkill,
  buildActuaryAuditReport,
  deleteEmployeeLocalSkill,
} from "./token-actuary.js";
import {
  applyEvolutionProposal,
  readVisionaryLabState,
  rejectEvolutionProposal,
  rollbackGeneSnapshot,
  runAmbitionDreamCycle,
  runGodelMetaEvolution,
  runSelfPlayArena,
  updateVisionaryConfig,
} from "./ambition-visionary.js";
import { db } from "../../../../../packages/database/src/index.js";
import { readWorkspaceLearning, configureWorkspaceLearning, queueWorkspaceLearning, controlWorkspaceLearningCard } from "./workspace-learning.js";
import {
  listEmployees,
  employeeCatalog,
  saveEmployee,
  archiveEmployee,
  listEmployeeTasks,
  createEmployeeTask,
  readEmployeeTask,
  controlEmployeeTask,
  rateEmployeeDelivery,
  supplementEmployeeTask,
  continueEmployeeTask,
  deleteEmployeeTask,
} from "./assistant-employees.js";
import { createGoal, updateGoal, controlGoal, goalDeliveries, listGoals, operatingNotices } from "./assistant-goals.js";

import { readWorkflows, saveWorkflow, removeWorkflow } from "./employee-workflows.js";

@Controller("api/v1/my-workspace/assistant/employees")
export class AssistantEmployeeController {
  @Get()
  @Header("Cache-Control", "private, no-store")
  directory(@Req() request: AuthRequest) {
    return listEmployees(context(request));
  }
  @Get("catalog")
  @Header("Cache-Control", "private, no-store")
  catalog(@Req() request: AuthRequest) {
    return employeeCatalog(context(request));
  }
  @Get("workflows")
  @Header("Cache-Control", "private, no-store")
  workflows(@Req() request: AuthRequest) {
    return readWorkflows(context(request));
  }
  @Post("workflows")
  saveWorkflow(@Req() request: AuthRequest, @Body() body: unknown) {
    return saveWorkflow(context(request), body);
  }
  @Post("workflows/remove")
  removeWorkflow(@Req() request: AuthRequest, @Body() body: unknown) {
    return removeWorkflow(context(request), body);
  }
  @Get("actuary-audit")
  @Header("Cache-Control", "private, no-store")
  actuaryAudit(@Req() request: AuthRequest, @Query("days") days?: string) {
    const c = context(request);
    const parsedDays = Number(days || 30);
    return buildActuaryAuditReport(
      db,
      c.actor.id,
      Number.isFinite(parsedDays) ? parsedDays : 30,
    );
  }
  @Get("evolution/learning")
  @Header("Cache-Control", "private, no-store")
  learning(@Req() request: AuthRequest) {
    return readWorkspaceLearning(context(request));
  }
  @Post("evolution/learning/config")
  learningConfig(@Req() request: AuthRequest, @Body() body: unknown) {
    return configureWorkspaceLearning(context(request), body);
  }
  @Post("evolution/learning/run")
  learningRun(@Req() request: AuthRequest) {
    return queueWorkspaceLearning(context(request));
  }
  @Post("evolution/learning/cards/:id/control")
  learningCard(@Req() request: AuthRequest, @Param("id") id: string, @Body() body: unknown) {
    return controlWorkspaceLearningCard(context(request), id, body);
  }
  @Get("evolution")
  @Header("Cache-Control", "private, no-store")
  evolutionLab(@Req() request: AuthRequest) {
    return readVisionaryLabState(context(request));
  }
  @Post("evolution/config")
  updateEvolutionConfig(@Req() request: AuthRequest, @Body() body: unknown) {
    return updateVisionaryConfig(context(request), body);
  }
  @Post("evolution/dream")
  triggerEvolutionDream(@Req() request: AuthRequest) {
    return runAmbitionDreamCycle(context(request).actor.id, {
      allowAutoApply: true,
    });
  }
  @Post("evolution/arena")
  triggerEvolutionArena(
    @Req() request: AuthRequest,
    @Body() body?: { employeeId?: string },
  ) {
    return runSelfPlayArena(
      context(request).actor.id,
      typeof body?.employeeId === "string" && body.employeeId.trim()
        ? body.employeeId.trim()
        : undefined,
    );
  }
  @Post("evolution/proposals/:proposalId/apply")
  applyProposal(
    @Req() request: AuthRequest,
    @Param("proposalId") proposalId: string,
  ) {
    return applyEvolutionProposal(context(request), proposalId);
  }
  @Post("evolution/proposals/:proposalId/reject")
  rejectProposal(
    @Req() request: AuthRequest,
    @Param("proposalId") proposalId: string,
  ) {
    return rejectEvolutionProposal(context(request), proposalId);
  }
  @Post("evolution/snapshots/:snapshotId/rollback")
  rollbackSnapshot(
    @Req() request: AuthRequest,
    @Param("snapshotId") snapshotId: string,
  ) {
    return rollbackGeneSnapshot(context(request).actor.id, snapshotId);
  }
  @Post("evolution/meta-evolve")
  triggerGodelMeta(@Req() request: AuthRequest) {
    return runGodelMetaEvolution(context(request).actor.id);
  }
  @Get("skills")
  @Header("Cache-Control", "private, no-store")
  skills(@Req() request: AuthRequest) {
    return readEmployeeSkillDocuments(context(request));
  }
  @Post("skills/apply")
  applySkills(@Req() request: AuthRequest, @Body() body: unknown) {
    return applyEmployeeSkillDocuments(context(request), body);
  }
  @Post()
  save(@Req() request: AuthRequest, @Body() body: unknown) {
    return saveEmployee(context(request), body);
  }
  @Post(":id/archive")
  archive(
    @Req() request: AuthRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return archiveEmployee(context(request), id, body);
  }
  @Post(":id/lessons")
  addLesson(
    @Req() request: AuthRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return addEmployeeLessonManual(context(request), id, body);
  }
  @Post(":id/lessons/:lessonId/toggle-pin")
  toggleLessonPin(
    @Req() request: AuthRequest,
    @Param("id") id: string,
    @Param("lessonId") lessonId: string,
  ) {
    return toggleEmployeeLessonPin(context(request), id, lessonId);
  }
  @Post(":id/lessons/:lessonId/delete")
  removeLesson(
    @Req() request: AuthRequest,
    @Param("id") id: string,
    @Param("lessonId") lessonId: string,
  ) {
    return deleteEmployeeLesson(context(request), id, lessonId);
  }
  @Post(":id/local-skills")
  addLocalSkill(
    @Req() request: AuthRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return addEmployeeLocalSkill(context(request), id, body);
  }
  @Post(":id/local-skills/:skillId/delete")
  removeLocalSkill(
    @Req() request: AuthRequest,
    @Param("id") id: string,
    @Param("skillId") skillId: string,
  ) {
    return deleteEmployeeLocalSkill(context(request), id, skillId);
  }
  @Get("operating-notices")
  @Header("Cache-Control", "private, no-store")
  notices(@Req() request:AuthRequest) {
    return operatingNotices(context(request));
  }
  @Get("goals")
  @Header("Cache-Control", "private, no-store")
  goals(
    @Req() request: AuthRequest,
    @Query("trashed") trashed?: string,
  ) {
    return listGoals(context(request), {
      trashed: trashed === "1" || trashed === "true",
    });
  }
  @Get("goals/:id/deliveries")
  @Header("Cache-Control", "private, no-store")
  deliveries(@Req() request: AuthRequest, @Param("id") id: string) {
    return goalDeliveries(context(request), id);
  }
  @Post("goals")
  createGoal(@Req() request: AuthRequest, @Body() body: unknown) {
    return createGoal(context(request), body);
  }
  @Post("goals/:id/update")
  updateGoal(
    @Req() request: AuthRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return updateGoal(context(request), id, body);
  }
  @Post("goals/:id/control")
  controlGoal(
    @Req() request: AuthRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return controlGoal(context(request), id, body);
  }
  @Get("tasks")
  @Header("Cache-Control", "private, no-store")
  tasks(@Req() request: AuthRequest, @Query("employeeId") employeeId?: string) {
    return listEmployeeTasks(context(request), employeeId);
  }
  @Post("tasks")
  create(@Req() request: AuthRequest, @Body() body: unknown) {
    return createEmployeeTask(context(request), body);
  }
  @Get("tasks/:id")
  @Header("Cache-Control", "private, no-store")
  task(@Req() request: AuthRequest, @Param("id") id: string) {
    return readEmployeeTask(context(request), id);
  }
  @Post("tasks/:id/rating")
  rateDelivery(@Req() request: AuthRequest, @Param("id") id: string, @Body() body: unknown) {
    return rateEmployeeDelivery(context(request),id,body);
  }
  @Post("tasks/:id/control")
  control(
    @Req() request: AuthRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return controlEmployeeTask(context(request), id, body);
  }
  @Post("tasks/:id/supplement")
  supplement(
    @Req() request: AuthRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return supplementEmployeeTask(context(request), id, body);
  }
  @Post("tasks/:id/continue")
  continueTask(
    @Req() request: AuthRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return continueEmployeeTask(context(request), id, body);
  }
  @Post("tasks/:id/delete")
  removeTask(@Req() request: AuthRequest, @Param("id") id: string) {
    return deleteEmployeeTask(context(request), id);
  }
  @Public()
  @Get("video-ref/:fileId")
  async videoRef(
    @Param("fileId") fileId: string,
    @Query("job") job: string,
    @Query("expires") expires: string,
    @Query("signature") signature: string,
    @Res() res: Response,
  ) {
    const { buffer, mime } = await readSignedTeamVideoRef(
      fileId,
      job,
      expires,
      signature,
    );
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Type", mime);
    res.send(buffer);
  }
}
