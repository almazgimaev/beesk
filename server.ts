import { defineCli, type BbPluginApi } from "@get-bb/plugin-sdk";
import { createTasksServer } from "./src/tasks/server-tasks";
import { createDispatcherServer } from "./src/dispatcher/server-dispatcher";
import { DISPATCHER_MIGRATIONS } from "./src/dispatcher/store";
import { createSecretStore } from "./src/secrets/server-secrets";
import { createTelegramServer } from "./src/notify/server-telegram";
import { createMigrateServer } from "./src/migrate/server-migrate";
import { createSidebarServer, sidebarMigrations } from "./src/sidebar/server";
import { createVoiceServer } from "./src/voice/server-voice";

/**
 * Beesk's backend: the sidebar server and the dispatcher module share one
 * database, one RPC contract and one `bb beesk` command tree. Nothing here
 * calls another plugin.
 */
export default async function plugin(bb: BbPluginApi) {
  const db = bb.storage.database();
  // No migration table yet means a brand-new install: nothing to carry over from older host settings.
  const freshInstall = db.prepare("SELECT 1 FROM sqlite_master WHERE name = '_bb_migrations'").get() === undefined;
  bb.storage.migrate(db, [...sidebarMigrations, ...DISPATCHER_MIGRATIONS]);
  const sidebar = await createSidebarServer(bb, db);
  const dispatcher = createDispatcherServer(bb, db);
  const tasks = createTasksServer(bb);
  const secrets = createSecretStore(bb, { freshInstall });
  const telegram = await createTelegramServer(bb, dispatcher.notifier, { freshInstall, secrets });
  // Voice is opt-in: every handler answers "off" until the user enables it and enters a key.
  const voice = createVoiceServer(
    bb,
    {
      thread: () => dispatcher.store.thread(),
      deliver: dispatcher.rotation.deliver,
      route: () => dispatcher.rotation.route(),
      choice: dispatcher.rotation.choice,
      cancel: dispatcher.rotation.cancel,
    },
    { freshInstall, secrets },
  );
  dispatcher.onThreadForgotten((threadId) => tasks.forgetThread(threadId));
  const migrate = createMigrateServer(bb, db, {
    applyDispatcher: dispatcher.importDispatcher,
    importColors: tasks.importMerge,
  });

  bb.rpc.register(
    { ...sidebar.contract, ...dispatcher.contract, ...tasks.contract, ...telegram.contract, ...voice.contract },
    {
      ...sidebar.handlers,
      ...dispatcher.handlers,
      ...tasks.handlers,
      ...telegram.handlers,
      ...voice.handlers,
    } as Parameters<typeof bb.rpc.register>[1],
  );
  bb.cli.register(
    defineCli({
      name: "beesk",
      summary: "Beesk: shelved thread list lifecycle, dispatcher, task colours and migration",
      commands: { ...sidebar.cliCommands, ...dispatcher.cliCommands, ...tasks.cliCommands, ...migrate.cliCommands },
    }),
  );
}
