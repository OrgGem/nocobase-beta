/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { randomUUID } from 'crypto';
import { QueryTypes } from 'sequelize';
import type { Sequelize, Transaction } from 'sequelize';
import { isStage, nextStage } from '../shared/lifecycle';
import type { Id, Project, Route, Stage } from '../shared/lifecycle';
import { object, requiredText, TaskError, uuid } from './validation';

export type Review = {
  id: string;
  taskId: string;
  stage: Stage;
  revision: number;
  rejectTo: Stage;
  reviewerIds: string[];
  workflowId: string;
  executionId: string | null;
  status: string;
  submittedBy: string;
  evidence: string;
};
export type Vote = { userId: string; decision: 'approve' | 'reject'; reason: string; at: Date };
type Task = { id: string; project: string; stage: string; revision: number; ownerId: string; status: string };

export class TaskStore {
  constructor(readonly sql: Sequelize) {}
  rows<T extends object>(query: string, bind: Record<string, unknown> = {}, transaction?: Transaction) {
    return this.sql.query<T>(query, { type: QueryTypes.SELECT, bind, transaction });
  }

  async projects() {
    const rows = await this.rows<Route & { project: string; intakeRole: string }>(
      'SELECT r.*, p."intakeRole" FROM team_tasks_store.routes r JOIN team_tasks_store.projects p ON p.code=r.project ORDER BY r.project',
    );
    const result = new Map<string, Project>();
    for (const { project, intakeRole, ...route } of rows) {
      if (!result.has(project)) result.set(project, { code: project, intakeRole, routes: [] });
      result.get(project).routes.push(route);
    }
    return Array.from(result.values());
  }
  async saveProject(project: Project) {
    await this.sql.transaction(async (transaction) => {
      await this.sql.query(
        'INSERT INTO team_tasks_store.projects(code,"intakeRole") VALUES ($code,$intakeRole) ON CONFLICT(code) DO UPDATE SET "intakeRole"=EXCLUDED."intakeRole"',
        { bind: { code: project.code, intakeRole: project.intakeRole }, transaction },
      );
      for (const row of project.routes) {
        await this.sql.query(
          `INSERT INTO team_tasks_store.routes(project,stage,"ownerId","reviewerIds","rejectTo",hours)
          VALUES ($project,$stage,$ownerId,CAST($reviewers AS jsonb),$rejectTo,$hours)
          ON CONFLICT(project,stage) DO UPDATE SET "ownerId"=EXCLUDED."ownerId","reviewerIds"=EXCLUDED."reviewerIds",
          "rejectTo"=EXCLUDED."rejectTo",hours=EXCLUDED.hours`,
          {
            bind: { ...row, project: project.code, reviewers: JSON.stringify(row.reviewerIds) },
            transaction,
          },
        );
      }
    });
  }
  intakeProjects(roles: string[]) {
    return this.rows<{ code: string }>(
      'SELECT code FROM team_tasks_store.projects WHERE "intakeRole"=ANY($roles) OR $root ORDER BY code',
      {
        roles,
        root: roles.includes('root'),
      },
    );
  }
  async createTask(input: Record<string, unknown>, actor: Id, roles: string[]) {
    const title = requiredText(input.title, 240, 'Enter a task title');
    const description = input.description ? requiredText(input.description, 30000, 'Invalid description') : '';
    const priority = input.priority ?? 'normal';
    if (!['low', 'normal', 'high', 'urgent'].includes(String(priority))) throw new TaskError('Invalid priority');
    const projects = await this.intakeProjects(roles);
    if (!projects.some(({ code }) => code === input.project))
      throw new TaskError('Intake is not allowed for this project', 403);
    const [row] = await this.rows<{ id: string }>(
      `INSERT INTO team_tasks_store.tasks(project,title,description,priority,"createdBy","requestKey")
      VALUES ($project,$title,$description,$priority,$actor,$key) ON CONFLICT ("createdBy","requestKey") DO UPDATE
      SET "requestKey"=EXCLUDED."requestKey" WHERE (tasks.project,tasks.title,tasks.description,tasks.priority)
        = (EXCLUDED.project,EXCLUDED.title,EXCLUDED.description,EXCLUDED.priority) RETURNING id`,
      {
        project: input.project,
        title,
        description,
        priority,
        actor,
        key: uuid(input.requestKey),
      },
    );
    if (!row) throw new TaskError('This request identifier was already used', 409);
    return row;
  }

  private async lockTask(input: Record<string, unknown>, actor: Id, transaction: Transaction) {
    if (!/^[1-9]\d{0,18}$/.test(String(input.taskId)) || !Number.isSafeInteger(input.revision)) {
      throw new TaskError('Invalid task or revision');
    }
    const [task] = await this.rows<Task>(
      `SELECT t.*, r."ownerId" FROM team_tasks_store.tasks t LEFT JOIN team_tasks_store.routes r
      ON r.project=t.project AND r.stage=CASE WHEN t.stage='release' THEN 'golive' ELSE t.stage END
      WHERE t.id=$id FOR UPDATE OF t`,
      { id: input.taskId },
      transaction,
    );
    if (!task || task.ownerId == null || String(actor) !== String(task.ownerId))
      throw new TaskError('Only the stage owner can do this', 403);
    if (task.revision !== input.revision) throw new TaskError('Refresh the task before submitting', 409);
    return task;
  }
  async submit(
    input: Record<string, unknown>,
    actor: Id,
    getWorkflowId: (stage: Stage) => Promise<Id>,
    checkUsers: (ids: string[]) => Promise<unknown>,
  ) {
    const evidence = requiredText(input.evidence, 12000, 'Provide evidence for this stage');
    return this.sql.transaction(async (transaction) => {
      const task = await this.lockTask(input, actor, transaction);
      if (!isStage(task.stage)) throw new TaskError('This task has finished its approval stages', 409);
      const [existing] = await this.rows<Review>(
        'SELECT * FROM team_tasks_store.reviews WHERE "taskId"=$task AND revision=$revision',
        {
          task: task.id,
          revision: task.revision,
        },
        transaction,
      );
      if (existing) {
        if (existing.evidence !== evidence || String(existing.submittedBy) !== String(actor))
          throw new TaskError('A review is already pending', 409);
        return { review: existing, created: false };
      }
      const [route] = await this.rows<Route>(
        'SELECT * FROM team_tasks_store.routes WHERE project=$project AND stage=$stage FOR SHARE',
        {
          project: task.project,
          stage: task.stage,
        },
        transaction,
      );
      if (
        String(route.ownerId) !== String(actor) ||
        !route.reviewerIds.length ||
        route.reviewerIds.includes(String(actor))
      ) {
        throw new TaskError('Review routing has changed. Refresh the task', 409);
      }
      const workflowId = await getWorkflowId(task.stage);
      await checkUsers(route.reviewerIds);
      const [review] = await this.rows<Review>(
        `INSERT INTO team_tasks_store.reviews
        (id,"taskId",revision,stage,"rejectTo","submittedBy",evidence,"reviewerIds","workflowId","dueAt","nextCheckAt")
        VALUES ($id,$task,$revision,$stage,$reject,$actor,$evidence,CAST($reviewers AS jsonb),$workflow,
        now()+make_interval(hours => $hours),now()+interval '30 seconds') RETURNING *`,
        {
          id: randomUUID(),
          task: task.id,
          revision: task.revision,
          stage: task.stage,
          reject: route.rejectTo,
          actor,
          evidence,
          reviewers: JSON.stringify(route.reviewerIds),
          workflow: workflowId,
          hours: route.hours,
        },
        transaction,
      );
      return { review, created: true };
    });
  }
  async release(input: Record<string, unknown>, actor: Id) {
    const evidence = requiredText(input.evidence, 12000, 'Record the deployment and verification result');
    return this.sql.transaction(async (transaction) => {
      const task = await this.lockTask(input, actor, transaction);
      if (task.stage !== 'release') throw new TaskError('Go-live approval is required before release', 409);
      await this.sql.query(
        `UPDATE team_tasks_store.tasks SET stage='done', revision=revision+1, "releasedBy"=$actor,
        "releasedAt"=now(), "releaseEvidence"=$evidence, "updatedAt"=now() WHERE id=$id`,
        { bind: { id: task.id, actor, evidence }, transaction },
      );
      return { id: task.id };
    });
  }
  async settle(
    review: Review,
    outcome: 'approved' | 'rejected' | 'interrupted',
    decisions: Vote[],
    executionId: Id | null,
  ) {
    await this.sql.transaction(async (transaction) => {
      const [locked] = await this.rows<{ id: string }>(
        `UPDATE team_tasks_store.reviews SET status=$outcome, "executionId"=$executionId,
        "decidedAt"=now(), decisions=CAST($decisions AS jsonb) WHERE id=$id AND status='pending'
        AND ("executionId" IS NULL OR "executionId"=$executionId) RETURNING id`,
        {
          outcome,
          executionId,
          decisions: JSON.stringify(decisions),
          id: review.id,
        },
        transaction,
      );
      if (!locked) return;
      const target =
        outcome === 'approved' ? nextStage(review.stage) : outcome === 'rejected' ? review.rejectTo : review.stage;
      const [task] = await this.rows<{ id: string }>(
        `UPDATE team_tasks_store.tasks SET stage=$target, revision=revision+1, "updatedAt"=now()
        WHERE id=$taskId AND stage=$stage AND revision=$revision RETURNING id`,
        {
          target,
          taskId: review.taskId,
          stage: review.stage,
          revision: review.revision,
        },
        transaction,
      );
      if (!task) throw new TaskError('Task revision no longer matches its pending review', 409);
    });
  }
  getReview(id: string) {
    return this.rows<Review>('SELECT * FROM team_tasks_store.reviews WHERE id=$id', { id });
  }
  async detail(id: string) {
    const [detail] = await this.rows<Review & { title: string; description: string }>(
      `SELECT r.*, t.title, t.description, t.project
      FROM team_tasks."taskReviews" r JOIN team_tasks.tasks t ON t.id=r."taskId" WHERE r.id=$id`,
      { id },
    );
    return detail;
  }
  dueForRecovery() {
    // Lease a bounded batch. Multiple app nodes can drain the queue without starving older, still-pending reviews.
    return this
      .rows<Review>(`WITH due AS (SELECT id FROM team_tasks_store.reviews WHERE status='pending' AND "nextCheckAt"<=now()
      ORDER BY "nextCheckAt",id FOR UPDATE SKIP LOCKED LIMIT 100)
      UPDATE team_tasks_store.reviews r SET "nextCheckAt"=now()+interval '1 minute' FROM due WHERE r.id=due.id RETURNING r.*`);
  }
  monitor() {
    return this.rows<{
      project: string;
      stage: Stage;
      pending: number;
      overdue: number;
      oldest: Date;
    }>(`SELECT project, stage,
      count(*)::integer AS pending, count(*) FILTER (WHERE "dueAt"<now())::integer AS overdue, min("submittedAt") AS oldest
      FROM team_tasks."taskReviews" WHERE status='pending' GROUP BY project,stage ORDER BY project,stage`);
  }
}

export function votesFrom(
  rows: { userId: Id; status: number; result?: unknown; updatedAt: Date }[],
  review: Review,
): Vote[] {
  return rows.flatMap((row) => {
    const result = object(row.result);
    if (!review.reviewerIds.includes(String(row.userId)) || String(row.userId) === String(review.submittedBy))
      return [];
    const decision = result._;
    if (!((decision === 'approve' && row.status === 1) || (decision === 'reject' && row.status === -5))) return [];
    return [
      {
        userId: String(row.userId),
        decision,
        reason: String(object(result.teamTaskReview).reason ?? ''),
        at: row.updatedAt,
      },
    ];
  });
}
