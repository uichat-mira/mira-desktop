import path from "node:path";
import { exportPackage } from "@/skills/skill-package.js";
import { publish, readUpload } from "./packages.js";
import type { FastifyPluginAsync } from "fastify";
import {
  getSkillCatalogDetail,
  getSkillCatalogFileContent,
  listSkillCatalogSummaries,
  type SkillCatalogSummary,
} from "@/skills/catalog.js";
import { getDefaultSkillRegistry, resolveUserSkillsRoot } from "@/skills/context/scanner.js";
import { migrateLegacyUserSkillPackages } from "@/skills/user-skill-migration.js";
import {
  deleteUserSkill,
  setUserSkillEnabled,
  updateUserSkill,
  type UpdateUserSkillInput,
} from "@/skills/user-skills.js";
import { success } from "@/utils/index.js";
import { badRequest, notFound, routeHandler } from "@/utils/route-errors.js";


type SetSkillEnabledBody = {
  enabled: boolean;
};

const withRuntimeStatus = <T extends SkillCatalogSummary>(skill: T) => ({
  ...skill,
  runtime: {
    requirements: [...skill.runtimeRequirements],
    status: skill.runtimeRequirements.length ? "unknown" as const : "not-required" as const,
  },
});

const getProtectedSkillIds = async () =>
  new Set(
    (await listSkillCatalogSummaries())
      .filter((skill) => skill.origin !== "user")
      .map((skill) => skill.id),
  );

const invalidateSkillDiscovery = () => {
  getDefaultSkillRegistry().invalidate();
};

const skillsRoutes: FastifyPluginAsync = async (app) => {
  const migration = await migrateLegacyUserSkillPackages();
  if (migration.migrated.length > 0) invalidateSkillDiscovery();

  app.get(
    "/skills/catalog",
    routeHandler("Failed to list Skill catalog", async () => {
      const disabledIds = new Set<string>();
      const skills = await listSkillCatalogSummaries(disabledIds);
      return success(
        { skills: skills.map(withRuntimeStatus), disabledIds: [...disabledIds] },
        "Skill catalog",
      );
    }),
  );

  type ImportQuery = {Querystring: {preview?: string; file?: string; replace?: string}};
  app.post<ImportQuery>(
    "/skills/import",
    routeHandler<ImportQuery>("Failed to import Skill", async (request) => {
      try {
        const result = await publish(await readUpload(request, request.query.preview === "1" || !!request.query.file), request.query);
        if ("choices" in result) return success(result, "请选择技能");
        if (!result.detail) throw new Error("技能导入失败");
        return success(withRuntimeStatus(result.detail), "技能已导入");
      } catch (error) {
        throw badRequest(error instanceof Error ? error.message : "技能导入失败");
      }
    }),
  );

  app.get<{Params: {id: string}}>(
    "/skills/:id/export",
    routeHandler<{Params: {id: string}}>("Failed to export Skill", async (request, reply) => {
      const detail = await getSkillCatalogDetail(request.params.id);
      const manifest = getDefaultSkillRegistry().get(request.params.id);
      if (!manifest || detail?.origin !== "user") throw badRequest("只能导出用户技能");
      try {
        const zip = await exportPackage(resolveUserSkillsRoot(), path.dirname(manifest.entry));
        return reply.type("application/zip").send(zip);
      } catch (error) {
        throw badRequest(error instanceof Error ? error.message : "技能导出失败");
      }
    }),
  );

  app.get<{ Params: { id: string } }>(
    "/skills/:id",
    routeHandler<{ Params: { id: string } }>("Failed to load Skill detail", async (request) => {
      const detail = await getSkillCatalogDetail(request.params.id);
      if (!detail) throw notFound(`Skill not found: ${request.params.id}`);
      return success(withRuntimeStatus(detail), "Skill detail");
    }),
  );

  app.get<{ Params: { id: string; "*": string } }>(
    "/skills/:id/files/*",
    routeHandler<{ Params: { id: string; "*": string } }>(
      "Failed to load Skill file",
      async (request) => {
        const relativePath = request.params["*"];
        const content = await getSkillCatalogFileContent(request.params.id, relativePath);
        if (!content) {
          throw notFound(`Skill file not found: ${request.params.id}/${relativePath}`);
        }
        return success(content, "Skill file content");
      },
    ),
  );

  app.put<{ Params: { id: string }; Body: UpdateUserSkillInput }>(
    "/skills/:id",
    routeHandler<{ Params: { id: string }; Body: UpdateUserSkillInput }>(
      "Failed to update Skill",
      async (request) => {
        const registry = getDefaultSkillRegistry();
        await registry.refresh();
        const manifest = registry.get(request.params.id);
        if (!manifest) throw notFound(`Skill not found: ${request.params.id}`);
        try {
          await updateUserSkill(manifest.entry, request.body ?? {});
        } catch (error) {
          throw badRequest(error instanceof Error ? error.message : "Skill 更新失败");
        }
        invalidateSkillDiscovery();
        const detail = await getSkillCatalogDetail(request.params.id);
        if (!detail) throw new Error("Updated Skill could not be rediscovered");
        return success(withRuntimeStatus(detail), "Skill updated");
      },
    ),
  );

  app.put<{ Params: { id: string }; Body: SetSkillEnabledBody }>(
    "/skills/:id/enabled",
    routeHandler<{ Params: { id: string }; Body: SetSkillEnabledBody }>(
      "Failed to change Skill enabled state",
      async (request) => {
        if (typeof request.body?.enabled !== "boolean") {
          throw badRequest("enabled must be a boolean");
        }

        // A disabled package is intentionally absent from the Registry, so
        // enabling must resolve it from the governed user-Skill directory.
        if (!request.body.enabled) {
          const detail = await getSkillCatalogDetail(request.params.id);
          if (!detail) throw notFound(`Skill not found: ${request.params.id}`);
          if (detail.origin !== "user") {
            throw badRequest("Only user-imported Skills can be disabled");
          }
        } else if ((await getProtectedSkillIds()).has(request.params.id)) {
          throw badRequest(
            `Skill id ${request.params.id} is now reserved by a system-installed Skill`,
          );
        }

        try {
          const changed = await setUserSkillEnabled(
            request.params.id,
            request.body.enabled,
          );
          invalidateSkillDiscovery();
          return success(
            changed,
            request.body.enabled ? "Skill enabled" : "Skill disabled",
          );
        } catch (error) {
          throw badRequest(
            error instanceof Error ? error.message : "Skill 状态更新失败",
          );
        }
      },
    ),
  );

  app.delete<{ Params: { id: string } }>(
    "/skills/:id",
    routeHandler<{ Params: { id: string } }>("Failed to delete Skill", async (request) => {
      const detail = await getSkillCatalogDetail(request.params.id);
      if (!detail) throw notFound(`Skill not found: ${request.params.id}`);
      if (detail.origin !== "user") {
        throw badRequest("Only user-imported Skills can be deleted");
      }

      const registry = getDefaultSkillRegistry();
      await registry.ensureLoaded();
      const manifest = registry.get(request.params.id);
      if (!manifest) throw notFound(`Skill not found: ${request.params.id}`);
      try {
        await deleteUserSkill(manifest.entry);
      } catch (error) {
        throw badRequest(error instanceof Error ? error.message : "Skill 删除失败");
      }
      invalidateSkillDiscovery();
      return success({ id: request.params.id }, "Skill deleted");
    }),
  );

  app.post<{ Params: { id: string } }>(
    "/skills/:id/runtime/install",
    routeHandler<{ Params: { id: string } }>(
      "Failed to install Skill runtime",
      async (request) => {
        const detail = await getSkillCatalogDetail(request.params.id);
        if (!detail) throw notFound(`Skill not found: ${request.params.id}`);
        if (!detail.runtimeRequirements.length) {
          return success(withRuntimeStatus(detail), "Skill does not require a runtime pack");
        }
        throw badRequest(`Unsupported Skill runtime requirement: ${detail.runtimeRequirements.join(", ")}`);
      },
    ),
  );
};

export default skillsRoutes;
