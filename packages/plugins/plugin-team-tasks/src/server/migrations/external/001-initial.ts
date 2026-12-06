/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { QueryTypes } from 'sequelize';
import type { Sequelize } from 'sequelize';
import { TaskError } from '../../validation';

// This migration runs only via the selected external source. NocoBase's main schema sync does not own these objects.
export async function initializeSchema(sql: Sequelize) {
  await sql.transaction(async (transaction) => {
    const options = { transaction };
    await sql.query("SELECT pg_advisory_xact_lock(hashtext('plugin-team-tasks:schema'))", options);
    const [marker] = await sql.query<{ installed: string | null }>(
      "SELECT to_regclass('team_tasks_store.schema_version') AS installed",
      { ...options, type: QueryTypes.SELECT },
    );
    if (marker.installed) {
      const [row] = await sql.query<{ version: number }>('SELECT version FROM team_tasks_store.schema_version', {
        ...options,
        type: QueryTypes.SELECT,
      });
      if (row?.version !== 1) throw new TaskError('Unsupported team task schema', 409);
      return;
    }
    await sql.query(
      `
      CREATE SCHEMA IF NOT EXISTS team_tasks;
      CREATE SCHEMA IF NOT EXISTS team_tasks_store;
      CREATE TABLE team_tasks_store.schema_version (version integer PRIMARY KEY);
      CREATE TABLE team_tasks_store.projects (
        code varchar(32) PRIMARY KEY, "intakeRole" text NOT NULL
      );
      CREATE TABLE team_tasks_store.routes (
        project varchar(32) NOT NULL REFERENCES team_tasks_store.projects(code),
        stage text NOT NULL, "ownerId" bigint NOT NULL, "reviewerIds" jsonb NOT NULL,
        "rejectTo" text NOT NULL, hours integer NOT NULL CHECK (hours BETWEEN 1 AND 8760),
        PRIMARY KEY (project, stage)
      );
      CREATE TABLE team_tasks_store.tasks (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, project varchar(32) NOT NULL REFERENCES team_tasks_store.projects(code),
        title varchar(240) NOT NULL, description text NOT NULL DEFAULT '', priority text NOT NULL,
        stage text NOT NULL DEFAULT 'intake', revision integer NOT NULL DEFAULT 1,
        "createdBy" bigint NOT NULL, "requestKey" uuid NOT NULL, "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(), "releasedBy" bigint, "releasedAt" timestamptz, "releaseEvidence" text,
        UNIQUE ("createdBy", "requestKey")
      );
      CREATE TABLE team_tasks_store.reviews (
        id uuid PRIMARY KEY, "taskId" bigint NOT NULL REFERENCES team_tasks_store.tasks(id),
        revision integer NOT NULL, stage text NOT NULL, "rejectTo" text NOT NULL, "submittedBy" bigint NOT NULL,
        evidence text NOT NULL, "reviewerIds" jsonb NOT NULL, "workflowId" bigint NOT NULL,
        "executionId" bigint UNIQUE, status text NOT NULL DEFAULT 'pending',
        "submittedAt" timestamptz NOT NULL DEFAULT now(), "dueAt" timestamptz NOT NULL,
        "decidedAt" timestamptz, decisions jsonb, "nextCheckAt" timestamptz NOT NULL DEFAULT now(),
        UNIQUE ("taskId", revision)
      );
      CREATE INDEX tt_tasks_project_stage ON team_tasks_store.tasks(project, stage, "updatedAt");
      CREATE INDEX tt_reviews_pending ON team_tasks_store.reviews("nextCheckAt") WHERE status = 'pending';
      CREATE INDEX tt_reviews_due ON team_tasks_store.reviews("dueAt") WHERE status = 'pending';
      CREATE INDEX tt_routes_owner ON team_tasks_store.routes("ownerId", project);
      -- OFFSET 0 also makes each published view read-only at the PostgreSQL boundary.
      CREATE VIEW team_tasks.tasks AS
        SELECT t.id, t.project, t.title, t.description, t.priority, t.stage, t.revision, r."ownerId",
          CASE WHEN v.id IS NOT NULL THEN 'in_review' WHEN t.stage = 'done' THEN 'done' ELSE 'in_progress' END AS status,
          v."dueAt", v."reviewerIds", t."createdBy", t."createdAt", t."updatedAt", t."releasedAt", t."releasedBy", t."releaseEvidence"
        FROM team_tasks_store.tasks t
        LEFT JOIN team_tasks_store.routes r ON r.project = t.project AND r.stage =
          CASE WHEN t.stage = 'release' THEN 'golive' WHEN t.stage = 'done' THEN NULL ELSE t.stage END
        LEFT JOIN team_tasks_store.reviews v ON v."taskId" = t.id AND v.revision = t.revision AND v.status = 'pending'
        OFFSET 0;
      CREATE VIEW team_tasks."taskReviews" AS
        SELECT v.id, v."taskId", t.project, v.revision, v.stage, v.status, v.evidence, v."submittedBy", v."reviewerIds",
          v."rejectTo", v."submittedAt", v."dueAt", v."decidedAt", v.decisions, v."workflowId", v."executionId"
        FROM team_tasks_store.reviews v JOIN team_tasks_store.tasks t ON t.id = v."taskId" OFFSET 0;
      INSERT INTO team_tasks_store.schema_version VALUES (1);
    `,
      options,
    );
  });
}
