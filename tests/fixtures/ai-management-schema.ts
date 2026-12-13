import { readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
export async function installAiManagementSchema(database: PGlite) {
  await database.exec(
    await readFile(
      "packages/database/migrations/104_agentai_connection.sql",
      "utf8",
    ),
  );
  await database.exec(
    await readFile(
      "packages/database/migrations/106_agentai_prices.sql",
      "utf8",
    ),
  );
  await database.exec(
    await readFile("packages/database/migrations/095_bailian_chat.sql", "utf8"),
  );
  await database.exec(
    await readFile(
      "packages/database/migrations/136_bailian_chat_catalog.sql",
      "utf8",
    ),
  );
  await database.exec(
    await readFile(
      "packages/database/migrations/091_ai_model_management.sql",
      "utf8",
    ),
  );
  await database.exec(
    await readFile(
      "packages/database/migrations/093_ai_usage_characters.sql",
      "utf8",
    ),
  );
  await database.exec(
    await readFile(
      "packages/database/migrations/094_bailian_video_usage.sql",
      "utf8",
    ),
  );
  await database.exec(
    await readFile(
      "packages/database/migrations/113_smart_model_selection.sql",
      "utf8",
    ),
  );
  await database.exec(
    await readFile(
      "packages/database/migrations/130_bailian_voice_usage.sql",
      "utf8",
    ),
  );
  await database.exec(
    await readFile(
      "packages/database/migrations/137_runware_connection.sql",
      "utf8",
    ),
  );
  await database.exec(
    await readFile(
      "packages/database/migrations/138_sanbao_connection.sql",
      "utf8",
    ),
  );
  await database.exec(
    await readFile(
      "packages/database/migrations/150_user_ai_usage_and_quotas.sql",
      "utf8",
    ),
  );
  await database.exec(
    await readFile(
      "packages/database/migrations/151_ai_usage_cached_tokens.sql",
      "utf8",
    ),
  );
}
