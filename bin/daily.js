#!/usr/bin/env node

const path = require('node:path');
const net = require('node:net');
// Lifecycle/status/help must not initialize the workspace database.
const data = () => require('../data/db.js');

const args = process.argv.slice(2);
const command = args[0];

async function main() {
  switch (command || 'start') {
    case 'start':
    case 'serve':
      runServer();
      break;

    case 'stop':
    case 'restart':
      console.error('Foreground-only mode: no verified daemon ownership. No process was signaled. Stop the exact terminal you started with Ctrl+C; then run daily start again.');
      process.exitCode = 1;
      break;

    case 'status':
      await showStatus();
      break;

    case 'mcp':
      runMcp();
      break;

    case 'add':
      handleAdd(args.slice(1));
      break;

    case 'list':
      handleList(args.slice(1));
      break;

    case 'task':
      handleTaskCommand(args.slice(1));
      break;

    case 'stats':
      console.log(JSON.stringify(data().getStats(), null, 2));
      break;

    case 'watchdog':
      // Real health check — delegate to the script
      require('node:child_process').spawnSync(
        'node',
        [path.join(__dirname, '..', 'scripts', 'watchdog.js')],
        { stdio: 'inherit' }
      );
      break;

    case 'scan-repos':
      // Real GitHub trending scan — delegate to the scraper script
      require('node:child_process').spawnSync(
        'node',
        [path.join(__dirname, '..', 'scripts', 'repo_star_tracker.js')],
        { stdio: 'inherit' }
      );
      break;

    case 'help':
    case '--help':
    case '-h':
      printHelp();
      break;

    default:
      console.error(`Unknown subcommand: ${command}`);
      printHelp();
      process.exit(1);
  }
}

function configuredPort({ allowEphemeral = false } = {}) {
  const value = process.env.DAILY_PORT ?? '3456';
  if (!/^[0-9]{1,5}$/.test(value) || Number(value) > 65535 ||
      (!allowEphemeral && Number(value) === 0)) {
    throw new Error('DAILY_PORT must be an integer ' + (allowEphemeral ? '0' : '1') + '..65535.');
  }
  return Number(value);
}

async function showStatus() {
  const port = configuredPort();
  // TCP reachability is not process ownership. Never query an unknown
  // responder's HTTP API or misrepresent its identity/metrics as Daily.
  const reachable = await new Promise(resolve => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    let completed = false;
    function finish(value) {
      if (completed) return;
      completed = true;
      socket.destroy();
      resolve(value);
    }
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.setTimeout(500, () => finish(false));
  });
  console.log(reachable
    ? `Port 127.0.0.1:${port} accepts TCP connections; process identity is unverified.`
    : `No TCP connection confirmed on 127.0.0.1:${port}; Daily status is unverified.`);
}

function runServer() {
  const port = configuredPort({allowEphemeral:true});
  const { startServer } = require('../server/index.js');
  const server = startServer(port);
  server.once('error', err => {
    console.error(err.code === 'EADDRINUSE'
      ? 'Port already occupied. No existing process was changed. Choose another DAILY_PORT.'
      : 'Daily could not start: ' + err.message);
    process.exitCode = 1;
  });
  server.once('listening', () => {
    console.log(`Open http://127.0.0.1:${server.address().port} in your browser. Stop this foreground terminal with Ctrl+C.`);
  });
}

function runMcp() {
  require('../mcp/index.js');
}

function handleAdd(cmdArgs) {
  const params = parseFlags(cmdArgs);
  const title = params.title || params.t;
  const category = params.category || params.c || 'custom';
  const content = params.content || params.m || params.markdown;
  const tagsStr = params.tags || '';

  if (!title || !content) {
    console.error('Error: --title and --content flags are required.');
    console.log('\nExample:\n  daily add --title "New AI Framework" --category ai_tool --content "# Content here" --tags "ai,js"\n');
    process.exit(1);
  }

  const tags = tagsStr ? tagsStr.split(',').map(s => s.trim()) : [];
  const created = data().addUpdate({
    title,
    category,
    markdown_content: content,
    tags,
    source_agent: params.agent || 'cli'
  });

  console.log(`\n✅ Added Daily Update #${created.id}`);
  console.log(`Title: ${created.title}`);
  console.log(`Category: ${created.category}`);
  console.log(`Tags: ${created.tags.join(', ')}\n`);
}

function handleList(cmdArgs) {
  const params = parseFlags(cmdArgs);
  const limit = params.limit ? parseInt(params.limit, 10) : 10;
  const category = params.category || params.c;
  if (Object.hasOwn(params, 'tag') && (typeof params.tag !== 'string' || !params.tag.trim())) {
    console.error('daily list --tag requires a non-empty tag value.');
    process.exitCode = 1;
    return;
  }

  const updates = data().getUpdates({ category, limit, tag: params.tag });

  console.log(`\n=== DAILY INTELLIGENCE FEED (${updates.length} entries) ===\n`);
  if (updates.length === 0) {
    console.log('No updates found.');
    return;
  }

  updates.forEach((u) => {
    const badge = `[${u.category.toUpperCase()}]`;
    const readMark = u.read_status ? '✓' : '• UNREAD';
    const dateStr = new Date(u.created_at).toLocaleString();
    console.log(`ID #${u.id} ${readMark} | ${badge} ${u.title}`);
    console.log(`   Date: ${dateStr} | Source: ${u.source_agent} | Tags: ${u.tags.join(', ')}`);
    if (u.metadata && u.metadata.repo_url) {
      console.log(`   Repo: ${u.metadata.repo_url} (${u.metadata.star_growth || ''})`);
    }
    console.log('---');
  });
}

function handleTaskCommand(taskArgs) {
  const sub = taskArgs[0];
  if (!sub || sub === 'list') {
    const tasks = data().getTasks();
    console.log('\n=== AUTONOMOUS TASKS & CRON JOBS ===\n');
    console.log(formatTaskTable(tasks));
    return;
  }

  if (sub === 'trigger') {
    const taskId = taskArgs[1];
    if (!taskId) {
      console.error('Usage: daily task trigger <task_id>');
      process.exit(1);
    }
    console.log(`Triggering task "${taskId}"...`);
    const scheduler = require('../server/scheduler.js');
    scheduler.runTask(taskId).then((res) => {
      console.log(`\nExecution ${res.success ? 'SUCCESSFUL' : 'FAILED'} (${res.durationMs}ms)`);
      console.log(`Output:\n${res.output}\n`);
    });
    return;
  }

  if (sub === 'pause' || sub === 'resume') {
    const taskId = taskArgs[1];
    if (!taskId) {
      console.error(`Usage: daily task ${sub} <task_id>`);
      process.exit(1);
    }
    const newStatus = sub === 'pause' ? 'paused' : 'active';
    const updated = data().updateTask(taskId, { status: newStatus });
    console.log(`✅ Task "${taskId}" status changed to: ${updated.status}`);
    return;
  }

  if (sub === 'add') {
    const params = parseFlags(taskArgs.slice(1));
    if (!params.id || !params.name || !params.cmd || !params.schedule) {
      console.error('Usage: daily task add --id <id> --name <name> --cmd <command> --schedule <cron/interval>');
      process.exit(1);
    }
    const created = data().addTask({
      id: params.id,
      name: params.name,
      command_or_prompt: params.cmd,
      schedule: params.schedule,
      status: 'active'
    });
    console.log(`✅ Autonomous task "${created.id}" created.`);
    return;
  }

  console.error(`Unknown task subcommand: ${sub}`);
  console.log('Supported: daily task list | daily task trigger <id> | daily task pause <id> | daily task resume <id>');
}

function formatTaskTable(tasks) {
  if (tasks.length === 0) return 'No tasks registered.';

  const header = '| TASK ID             | NAME                             | SCHEDULE         | STATUS   | LAST RUN            |';
  const sep    = '|---------------------|----------------------------------|------------------|----------|---------------------|';
  const rows = tasks.map(t => {
    const id = pad(t.id, 19);
    const name = pad(t.name.slice(0, 32), 32);
    const sched = pad(t.schedule.slice(0, 16), 16);
    const status = pad(t.status.toUpperCase(), 8);
    const lastRun = pad(t.last_run_at ? new Date(t.last_run_at).toLocaleTimeString() : 'Never', 19);
    return `| ${id} | ${name} | ${sched} | ${status} | ${lastRun} |`;
  });

  return [header, sep, ...rows].join('\n');
}

function pad(str, len) {
  str = String(str || '');
  if (str.length >= len) return str.slice(0, len);
  return str + ' '.repeat(len - str.length);
}

function parseFlags(argsArr) {
  const flags = {};
  for (let i = 0; i < argsArr.length; i++) {
    const arg = argsArr[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argsArr[i + 1];
      if (next && !next.startsWith('-')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else if (arg.startsWith('-')) {
      const key = arg.slice(1);
      const next = argsArr[i + 1];
      if (next && !next.startsWith('-')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    }
  }
  return flags;
}

function printHelp() {
  console.log(`
Daily — Workspace, Intelligence Feed & Autonomous Task Dashboard

USAGE:
  daily / daily start        Start the local viewer in foreground
  daily serve                Same foreground viewer (task execution disabled)
  daily stop/restart         Disabled; stop the exact terminal with Ctrl+C
  daily status               Report loopback port reachability, identity unverified
  daily list                 Print recent feed updates to terminal
  daily list --tag <tag>     Filter by exact, case-sensitive tag
  daily add [flags]          Add a new update entry via CLI
  daily task list            Display autonomous tasks table
  daily task trigger <id>    Manually trigger execution of task <id>
  daily task pause <id>      Pause autonomous task cron execution
  daily task resume <id>     Resume autonomous task cron execution
  daily mcp                  Start Stdio MCP server
`);
}

main().catch(err => {
  console.error('Fatal CLI Error:', err);
  process.exit(1);
});
