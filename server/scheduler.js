const { exec } = require('node:child_process');
const db = require('../data/db.js');

let schedulerInterval = null;

function runTask(taskId) {
  return new Promise((resolve) => {
    const task = db.getTaskById(taskId);
    if (!task) {
      return resolve({ success: false, taskId, error: `Task ${taskId} not found.`, output: `Task ${taskId} not found.`, durationMs: 0 });
    }

    const nowIso = new Date().toISOString();
    db.updateTask(taskId, { status: 'running', last_run_at: nowIso });

    const startTime = Date.now();
    let commandToExec = task.command_or_prompt;

    // Agentic execution binding: format command according to agent_type if not a direct script
    const agentType = (task.agent_type || 'system').toLowerCase();
    const isDirectScript = /^(node|python|python3|bash|sh|daily|\/|\.\/)/.test(commandToExec.trim());

    if (!isDirectScript) {
      if (agentType === 'hermes') {
        // hermes CLI has no `run` subcommand; use -z for one-shot prompts
        commandToExec = `hermes -z ${JSON.stringify(commandToExec)}`;
      } else if (agentType === 'opencode') {
        commandToExec = `opencode run ${JSON.stringify(commandToExec)}`;
      } else if (agentType === 'claude') {
        commandToExec = `claude -p ${JSON.stringify(commandToExec)}`;
      }
    }

    exec(commandToExec, { timeout: 45000 }, (error, stdout, stderr) => {
      const durationMs = Date.now() - startTime;
      const rawOutput = (stdout + '\n' + stderr).trim() || (error ? error.message : 'Execution completed with no output.');
      // A manual run is not a request to resume a paused schedule. A pause
      // issued while the child is running must also survive completion.
      // Respect an explicit resume during that run (current status 'active').
      const formattedOutput = `[${error ? 'ERROR' : 'SUCCESS'}] (${durationMs}ms) ${rawOutput}`;

      db.completeTaskExecution(taskId, {
        wasPaused: task.status === 'paused',
        executionStatus: error ? 'error' : 'active',
        lastRunAt: new Date().toISOString(),
        lastOutput: formattedOutput
      });

      // Schedule state and execution outcome are different things.
      db.logTaskExecution(taskId, error ? 'failed' : 'success', formattedOutput);

      resolve({
        success: !error,
        taskId,
        output: formattedOutput,
        durationMs
      });
    });
  });
}

function startScheduler(intervalMs = 60000) {
  if (schedulerInterval) return;
  
  // Run an immediate check on active tasks
  checkScheduledTasks();

  schedulerInterval = setInterval(() => {
    checkScheduledTasks();
  }, intervalMs);
}

function stopScheduler() {
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
    schedulerInterval = null;
  }
}

function checkScheduledTasks() {
  try {
    const activeTasks = db.getTasks({ status: 'active' });
    const now = new Date();

    for (const task of activeTasks) {
      if (!task.last_run_at) continue;

      // Basic interval calculation
      const lastRun = new Date(task.last_run_at);
      const elapsedMinutes = (now.getTime() - lastRun.getTime()) / (1000 * 60);

      let shouldRun = false;
      if (task.schedule.includes('every 30m') && elapsedMinutes >= 30) {
        shouldRun = true;
      } else if (task.schedule.includes('every 6h') && elapsedMinutes >= 360) {
        shouldRun = true;
      } else if (task.schedule.includes('daily') && elapsedMinutes >= 1440) {
        shouldRun = true;
      }

      if (shouldRun) {
        console.log(`[SCHEDULER] Auto-triggering task: ${task.id} (${task.name}) [Agent: ${task.agent_type || 'system'}]`);
        runTask(task.id);
      }
    }
  } catch (err) {
    console.error('[SCHEDULER ERROR]', err);
  }
}

module.exports = {
  runTask,
  startScheduler,
  stopScheduler
};
