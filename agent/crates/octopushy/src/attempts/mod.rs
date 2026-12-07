//! Attempt bookkeeping: accepting assignments, running them concurrently up to
//! the server's limit, cancelling, and handing logs and results to whichever
//! connection is current.
//!
//! Attempts are independent of connections: they keep running while the agent
//! reconnects. Each connection keeps a [`SessionCursor`] of what it has sent, so
//! a new connection starts from scratch and resends retained log lines and every
//! unacknowledged result.

pub mod limiter;
pub mod logs;
pub mod recovery;
pub mod workspace;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::panic::AssertUnwindSafe;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::Result;
use futures::FutureExt;
use octopushy_proto::v1::{
    AgentMessage, Assignment, AttemptLog, AttemptResult, AttemptStarted, AttemptStateSnapshot,
    Outcome, agent_message::Kind,
};
use prost::Message;
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

use crate::executors::opentofu::state::{self, Snapshots};
use crate::executors::{self, ExecContext, ExecutorConfig, Failure, Secrets};
use crate::identity::now_ms;
use crate::masking::Masker;
use crate::outbox::{Outbox, OutboxRecord};
use crate::paths::is_safe_id;
use limiter::Limiter;
use logs::{AttemptLogger, LogBuffer, MAX_BATCH_LINES};

/// Operator-requested interruption of a running change, never ordinary cancel.
pub const FORCE_STOP_CAPABILITY: &str = "forced-mutation-stop-v1";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    Queued,
    Running,
    /// The result is in the outbox, waiting for `ResultAck`.
    Finished,
    /// The server acknowledged the result; its files are being removed. Nothing of it is sent
    /// again, and a draining agent waits for it.
    Acknowledged,
}

struct Entry {
    order: u64,
    executor: String,
    action: String,
    state: State,
    /// Whether the executor started. A finished attempt can be one that never did.
    started: bool,
    mutating: bool,
    force_stopped: bool,
    cancel: CancellationToken,
    logs: Arc<LogBuffer>,
    logger: AttemptLogger,
    snapshots: Snapshots,
    /// The server sent the assignment again; resend the result even if this
    /// connection already sent it.
    resend_result: bool,
    /// Kept in memory only when it could not be written to the outbox.
    memory_result: Option<AttemptResult>,
    /// Whether the attempt has an outbox file and workspace to clean up.
    on_disk: bool,
}

/// What one connection has already sent.
#[derive(Debug, Default)]
pub struct SessionCursor {
    log_next: HashMap<String, u64>,
    started_sent: HashSet<String>,
    results_sent: HashSet<String>,
}

/// Runs and tracks attempts.
pub struct AttemptManager {
    entries: Mutex<BTreeMap<String, Entry>>,
    next_order: AtomicU64,
    limiter: Arc<Limiter>,
    outbox: Outbox,
    work_dir: PathBuf,
    exec: Arc<ExecutorConfig>,
    wake: Arc<Notify>,
    draining: AtomicBool,
}

impl AttemptManager {
    pub fn new(work_dir: PathBuf, outbox: Outbox, exec: Arc<ExecutorConfig>) -> Arc<Self> {
        Arc::new(Self {
            entries: Mutex::new(BTreeMap::new()),
            next_order: AtomicU64::new(0),
            limiter: Limiter::new(1),
            outbox,
            work_dir,
            exec,
            wake: Arc::new(Notify::new()),
            draining: AtomicBool::new(false),
        })
    }

    /// Reports attempts the previous process left behind and queues every
    /// unacknowledged result for sending.
    pub fn recover(&self) -> Result<usize> {
        let ids = recovery::recover(&self.work_dir, &self.outbox)?;
        let count = ids.len();
        let mut entries = self.entries.lock().unwrap();
        for id in ids {
            // Only a marker that says so rules out a start.
            let started = !matches!(
                workspace::read(&workspace::dir(&self.work_dir, &id)),
                Ok(Some(workspace::Marker {
                    phase: workspace::Phase::Queued,
                    ..
                }))
            );
            let logs = Arc::new(LogBuffer::default());
            let logger =
                AttemptLogger::new(logs.clone(), Arc::new(Masker::default()), self.wake.clone());
            entries.insert(
                id,
                Entry {
                    order: self.next_order.fetch_add(1, Ordering::Relaxed),
                    executor: String::new(),
                    action: String::new(),
                    state: State::Finished,
                    started,
                    // The executor and action are unknown after a restart. If the stored result
                    // is later unreadable, that must read as "cannot tell", never as a failure.
                    mutating: true,
                    force_stopped: false,
                    cancel: CancellationToken::new(),
                    logs,
                    logger,
                    snapshots: Snapshots::default(),
                    resend_result: false,
                    memory_result: None,
                    on_disk: true,
                },
            );
        }
        Ok(count)
    }

    /// Signalled when there is something new to send.
    pub fn wake_handle(&self) -> Arc<Notify> {
        self.wake.clone()
    }

    pub fn set_concurrency(&self, max: u32) {
        let runtime = &self.exec.runtime;
        let max = match &runtime.users {
            _ if runtime.is_container() => max as usize,
            Some(pool) if pool.size() < max as usize => {
                tracing::info!(
                    requested = max,
                    users = pool.size(),
                    "each attempt runs its tools as a user of its own; limiting concurrency to the users there are"
                );
                pool.size()
            }
            Some(_) => max as usize,
            None => {
                tracing::warn!(
                    requested = max,
                    "local tools share the agent user; limiting concurrency to one attempt"
                );
                1
            }
        };
        self.limiter.set_limit(max);
    }

    pub fn concurrency(&self) -> usize {
        self.limiter.limit()
    }

    /// Attempts accepted and not finished, for `Hello` and `Heartbeat`.
    pub fn active_ids(&self) -> Vec<String> {
        let entries = self.entries.lock().unwrap();
        let mut active: Vec<(&u64, &String)> = entries
            .iter()
            .filter(|(_, e)| matches!(e.state, State::Queued | State::Running))
            .map(|(id, e)| (&e.order, id))
            .collect();
        active.sort();
        active.into_iter().map(|(_, id)| id.clone()).collect()
    }

    /// Whether no attempt is queued or running.
    pub fn is_idle(&self) -> bool {
        self.entries
            .lock()
            .unwrap()
            .values()
            .all(|e| matches!(e.state, State::Finished | State::Acknowledged))
    }

    /// Results waiting for acknowledgement, or acknowledged with their files not yet removed.
    pub fn unacknowledged(&self) -> usize {
        self.entries
            .lock()
            .unwrap()
            .values()
            .filter(|e| matches!(e.state, State::Finished | State::Acknowledged))
            .count()
    }

    /// Accepts an assignment and starts it in the background.
    pub fn accept(self: &Arc<Self>, assignment: Assignment) {
        let id = assignment.attempt_id.clone();
        // The operator's tool variables are masked as the assignment's secrets are.
        let masker = Arc::new(Masker::new(
            assignment
                .secrets
                .values()
                .map(String::as_str)
                .chain(self.exec.runtime.tool_env.values()),
        ));
        let logs = Arc::new(LogBuffer::default());
        let logger = AttemptLogger::new(logs.clone(), masker, self.wake.clone());
        let cancel = CancellationToken::new();
        let snapshots = Snapshots::default();
        let safe = is_safe_id(&id);
        let mutating = effective_mutating(&assignment);
        {
            let mut entries = self.entries.lock().unwrap();
            if let Some(existing) = entries.get_mut(&id) {
                if existing.state == State::Acknowledged {
                    tracing::info!(attempt = %id, "ignoring an assignment whose result was acknowledged");
                } else if existing.state == State::Finished {
                    tracing::info!(attempt = %id, "assignment received again; resending its result");
                    existing.resend_result = true;
                    self.wake.notify_one();
                } else {
                    tracing::info!(attempt = %id, "ignoring a duplicate assignment");
                }
                return;
            }
            entries.insert(
                id.clone(),
                Entry {
                    order: self.next_order.fetch_add(1, Ordering::Relaxed),
                    executor: assignment.executor.clone(),
                    action: assignment.action.clone(),
                    state: State::Queued,
                    started: false,
                    mutating,
                    force_stopped: false,
                    cancel: cancel.clone(),
                    logs,
                    logger: logger.clone(),
                    snapshots: snapshots.clone(),
                    resend_result: false,
                    memory_result: None,
                    on_disk: safe,
                },
            );
        }
        tracing::info!(
            attempt = %id, executor = %assignment.executor, action = %assignment.action,
            "accepted assignment"
        );

        if !safe {
            // Kept in memory only: nothing touches the disk.
            self.finish(
                &id,
                failed(&id, "the attempt ID is not usable as a file name"),
            );
            return;
        }
        // Decided now: an assignment that arrives once the agent drains is refused.
        let draining = self.draining.load(Ordering::SeqCst);
        let manager = self.clone();
        tokio::spawn(async move {
            manager
                .start(assignment, draining, mutating, logger, cancel, snapshots)
                .await;
        });
    }

    /// Creates the workspace and its durable `queued` marker, then runs the attempt. Its disk
    /// writes run on a blocking thread, off the connection's loop, so the fsyncs of attempts
    /// accepted together overlap instead of queueing behind each other.
    async fn start(
        self: Arc<Self>,
        assignment: Assignment,
        draining: bool,
        mutating: bool,
        log: AttemptLogger,
        cancel: CancellationToken,
        snapshots: Snapshots,
    ) {
        let id = assignment.attempt_id.clone();
        if draining {
            log.agent("the agent is shutting down; not starting this attempt");
            self.settle(&id, failed(&id, "the agent is shutting down"))
                .await;
            return;
        }
        let (work, ws_id) = (self.work_dir.clone(), id.clone());
        let (executor, action) = (assignment.executor.clone(), assignment.action.clone());
        let created =
            blocking(move || workspace::create(&work, &ws_id, &executor, &action, mutating)).await;
        let ws = match created {
            Ok(ws) => ws,
            Err(e) => {
                let msg = format!("could not create the attempt workspace: {e:#}");
                self.settle(&id, failed(&id, &log.mask(&msg))).await;
                return;
            }
        };
        self.run_attempt(assignment, ws, log, cancel, snapshots)
            .await;
    }

    async fn run_attempt(
        self: Arc<Self>,
        assignment: Assignment,
        ws: PathBuf,
        log: AttemptLogger,
        cancel: CancellationToken,
        snapshots: Snapshots,
    ) {
        let id = assignment.attempt_id.clone();
        let permit = tokio::select! {
            biased;
            _ = cancel.cancelled() => {
                log.agent("cancelled before it started");
                self.settle(&id, result(&id, Outcome::Cancelled, "cancelled before it started")).await;
                return;
            }
            p = self.limiter.acquire() => p,
        };
        // A user of its own for the attempt's tools, when the runtime gives each one.
        let lease = match self
            .exec
            .runtime
            .users
            .as_ref()
            .filter(|_| !self.exec.runtime.is_container())
        {
            None => None,
            Some(pool) => {
                let lease = tokio::select! {
                    biased;
                    _ = cancel.cancelled() => {
                        log.agent("cancelled before it started");
                        self.settle(&id, result(&id, Outcome::Cancelled, "cancelled before it started")).await;
                        return;
                    }
                    l = pool.lease(&assignment.executor) => l,
                };
                match lease {
                    Ok(lease) => lease,
                    Err(e) => {
                        self.settle(&id, failed(&id, &format!("{e:#}"))).await;
                        return;
                    }
                }
            }
        };
        let marker = ws.clone();
        if let Err(e) = blocking(move || workspace::mark_running(&marker)).await {
            self.settle(
                &id,
                failed(&id, &format!("could not update the attempt marker: {e:#}")),
            )
            .await;
            return;
        }
        let mutating = {
            let mut entries = self.entries.lock().unwrap();
            let entry = entries
                .get_mut(&id)
                .expect("attempt entry exists while running");
            entry.state = State::Running;
            entry.started = true;
            entry.mutating
        };
        self.wake.notify_one();

        let executor = assignment.executor.clone();
        let action = assignment.action.clone();
        log.agent(format!(
            "starting {executor}/{action} (octopushy {})",
            crate::VERSION
        ));
        let ctx = ExecContext {
            attempt_id: id.clone(),
            action: assignment.action,
            input_json: assignment.input_json,
            secrets: Secrets::new(assignment.secrets),
            files_tar_gz: assignment.files_tar_gz,
            artifacts: assignment.artifacts,
            workspace: ws,
            log: log.clone(),
            cancel: cancel.clone(),
            mutating,
            snapshots,
            tool_user: lease.as_ref().map(|l| l.user()),
        };
        let started = Instant::now();
        let run = executors::run(&self.exec, &executor, &ctx);
        let outcome = AssertUnwindSafe(run).catch_unwind().await;
        let mut res = match outcome {
            Ok(Ok(success)) => AttemptResult {
                attempt_id: id.clone(),
                outcome: Outcome::Succeeded as i32,
                outputs_json: crate::plain_json::to_string(&success.outputs),
                error: String::new(),
                artifacts: success.artifacts,
            },
            // A read the server cancelled changed nothing, whatever its tool could tell when stopped.
            Ok(Err(Failure::Uncertain(_))) if cancel.is_cancelled() && !mutating => {
                result(&id, Outcome::Cancelled, "cancelled by the server")
            }
            Ok(Err(Failure::Uncertain(message))) => result(&id, Outcome::Uncertain, &message),
            Ok(Err(Failure::Cancelled)) => {
                result(&id, Outcome::Cancelled, "cancelled by the server")
            }
            Ok(Err(Failure::Failed { .. })) if cancel.is_cancelled() && !mutating => {
                result(&id, Outcome::Cancelled, "cancelled by the server")
            }
            Ok(Err(Failure::Failed { message, outputs })) => AttemptResult {
                attempt_id: id.clone(),
                outcome: Outcome::Failed as i32,
                outputs_json: outputs
                    .map(|o| crate::plain_json::to_string(&o))
                    .unwrap_or_else(|| "{}".into()),
                error: message,
                artifacts: Vec::new(),
            },
            Err(_) if mutating => result(
                &id,
                Outcome::Uncertain,
                "the mutating executor panicked; inspect the target before retrying",
            ),
            Err(_) => failed(&id, "internal error: the executor panicked"),
        };
        // A process of the tool's user outlived a run: whatever the executor says, what the tool
        // left can be anything that process made it, so nothing of it is reported. A change that
        // may have run is uncertain, never retried, and comes back with no state, as an apply
        // that returns none is; a read failed.
        let tainted = lease.as_ref().is_some_and(|l| l.tainted());
        if tainted {
            let why = "a process of the tool's user outlived a tool run, so nothing the tool \
                       left was read or reported; the user is quarantined";
            res = if mutating {
                result(
                    &id,
                    Outcome::Uncertain,
                    &format!("{why}. Inspect the target before planning again"),
                )
            } else {
                failed(&id, why)
            };
            log.agent(why);
        }
        res.error = log.mask(&res.error);
        // Whatever the outcome, the state records what the apply did, unless it cannot be trusted.
        if executor == "opentofu" && action == "apply" && !tainted {
            res.artifacts.extend(state::read(&ctx.workspace));
        }
        // Nothing of the user's outlives the attempt, and the next attempt it runs for cannot
        // reach this one's workspace.
        if let Some(lease) = lease {
            lease.release(&ctx.workspace).await;
        }
        let secs = started.elapsed().as_secs_f64();
        match res.outcome() {
            Outcome::Succeeded => log.agent(format!("succeeded in {secs:.1}s")),
            other => log.agent(format!(
                "{} after {secs:.1}s: {}",
                outcome_word(other),
                res.error
            )),
        }
        drop(permit);
        self.settle(&id, res).await;
    }

    /// [`Self::finish`] on a blocking thread: it writes the result durably.
    async fn settle(self: &Arc<Self>, id: &str, result: AttemptResult) {
        let (manager, id) = (self.clone(), id.to_owned());
        let finished = blocking(move || {
            manager.finish(&id, result);
            Ok(())
        })
        .await;
        if let Err(e) = finished {
            tracing::error!("storing an attempt's result: {e:#}");
        }
    }

    /// Stores the result and marks the attempt finished.
    fn finish(&self, id: &str, mut result: AttemptResult) {
        let (mutating, force_stopped) = self
            .entries
            .lock()
            .unwrap()
            .get(id)
            .map(|e| (e.mutating, e.force_stopped))
            .unwrap_or_default();
        if force_stopped {
            result.outcome = Outcome::Uncertain as i32;
            result.error = "force stopped by the operator; the change is uncertain, inspect the target before planning again".into();
        }
        bound_result(&mut result, mutating);
        let on_disk = self
            .entries
            .lock()
            .unwrap()
            .get(id)
            .is_some_and(|e| e.on_disk);
        let mut memory = None;
        if on_disk {
            if let Err(e) = self
                .outbox
                .put(&OutboxRecord::from_result(&result, now_ms()))
            {
                tracing::error!(attempt = %id, "{e:#}; keeping the result in memory only");
                memory = Some(result.clone());
            }
        } else {
            memory = Some(result.clone());
        }
        tracing::info!(
            attempt = %id, outcome = result.outcome().as_str_name(),
            "attempt finished"
        );
        if let Some(entry) = self.entries.lock().unwrap().get_mut(id) {
            entry.state = State::Finished;
            entry.memory_result = memory;
        }
        self.wake.notify_one();
    }

    /// Ordinary cancellation never interrupts a running mutation.
    pub fn cancel(&self, id: &str) {
        self.cancel_requested(id, false);
    }

    /// Forced cancellation is the operator-only exception advertised in Hello.
    pub fn cancel_requested(&self, id: &str, force: bool) {
        let mut entries = self.entries.lock().unwrap();
        let Some(entry) = entries.get_mut(id) else {
            tracing::debug!(attempt = %id, "cancel for an unknown attempt");
            return;
        };
        match entry.state {
            State::Finished | State::Acknowledged => {}
            State::Queued => entry.cancel.cancel(),
            State::Running if entry.mutating && !force => {
                entry.logger.agent(format!(
                    "cancel requested; refused, because {}/{} must not be interrupted",
                    entry.executor, entry.action
                ));
                tracing::warn!(attempt = %id, "refusing to cancel a running {}/{}", entry.executor, entry.action);
            }
            State::Running => {
                entry.force_stopped = entry.mutating;
                entry.logger.agent(if entry.force_stopped {
                    "force stop requested by the operator; stopping the tool, outcome uncertain"
                } else {
                    "cancel requested by the server; stopping"
                });
                entry.cancel.cancel();
            }
        }
    }

    /// Handles `ResultAck`: forgets the attempt and deletes its files before it returns.
    pub fn ack(&self, id: &str) {
        if let Some(on_disk) = self.begin_ack(id) {
            self.remove_acknowledged(id, on_disk);
        }
    }

    /// Handles `ResultAck` as the connection's loop does: the files go on a blocking thread, so
    /// the loop does not wait for their fsyncs. Until they are gone the attempt counts as
    /// unacknowledged, so a draining agent waits for them, and nothing of it is sent again.
    pub fn ack_in_background(self: &Arc<Self>, id: &str) {
        if let Some(on_disk) = self.begin_ack(id) {
            let (manager, id) = (self.clone(), id.to_owned());
            tokio::task::spawn_blocking(move || manager.remove_acknowledged(&id, on_disk));
        }
    }

    /// Marks a finished attempt acknowledged. Returns whether it has files to remove, or `None`
    /// when there is nothing to do.
    fn begin_ack(&self, id: &str) -> Option<bool> {
        let mut entries = self.entries.lock().unwrap();
        match entries.get_mut(id) {
            Some(e) if e.state == State::Finished => {
                e.state = State::Acknowledged;
                Some(e.on_disk)
            }
            Some(e) if e.state == State::Acknowledged => None,
            Some(_) => {
                tracing::warn!(attempt = %id, "acknowledgement for an attempt that has not finished");
                None
            }
            None => Some(is_safe_id(id)),
        }
    }

    fn remove_acknowledged(&self, id: &str, on_disk: bool) {
        if on_disk {
            self.remove_files(id);
        }
        self.entries.lock().unwrap().remove(id);
        // A draining connection checks again whether everything is acknowledged.
        self.wake.notify_one();
    }

    fn remove_files(&self, id: &str) {
        // The marker and the record of a started change go first: a workspace
        // without them is discarded at startup, while either without an outbox
        // entry would be reported as an interrupted attempt. If they cannot be
        // removed the result stays, and is acknowledged again after a restart.
        let ws = workspace::dir(&self.work_dir, id);
        if let Err(e) = workspace::forget(&ws) {
            tracing::error!(attempt = %id, "{e:#}; keeping the acknowledged result");
            return;
        }
        if let Err(e) = self.outbox.remove(id) {
            tracing::error!(attempt = %id, "{e:#}");
        }
        tracing::debug!(attempt = %id, "result acknowledged; removing the workspace");
        workspace::remove(&ws);
    }

    /// Stops accepting work and cancels everything that may be cancelled.
    pub fn drain(&self) {
        self.draining.store(true, Ordering::SeqCst);
        let entries = self.entries.lock().unwrap();
        for entry in entries.values() {
            match entry.state {
                State::Queued => entry.cancel.cancel(),
                State::Running if !entry.mutating => {
                    entry.logger.agent("the agent is shutting down; stopping");
                    entry.cancel.cancel();
                }
                _ => {}
            }
        }
    }

    /// Everything a connection has not sent yet: `AttemptStarted`, log batches,
    /// then results, per attempt in the order they were accepted.
    pub fn collect(&self, cursor: &mut SessionCursor) -> Vec<AgentMessage> {
        struct Pending {
            id: String,
            started: bool,
            logs: Arc<LogBuffer>,
            snapshots: Snapshots,
            result: Option<Option<AttemptResult>>,
            mutating: bool,
        }
        let mut pending: Vec<(u64, Pending)> = {
            let mut entries = self.entries.lock().unwrap();
            entries
                .iter_mut()
                .filter(|(_, e)| e.state != State::Acknowledged)
                .map(|(id, e)| {
                    // Once per connection for every attempt that started, so a
                    // Started lost with a dropped connection is repaired.
                    let started = e.started && cursor.started_sent.insert(id.clone());
                    let want_result = e.state == State::Finished
                        && (!cursor.results_sent.contains(id)
                            || std::mem::take(&mut e.resend_result));
                    (
                        e.order,
                        Pending {
                            id: id.clone(),
                            started,
                            logs: e.logs.clone(),
                            snapshots: e.snapshots.clone(),
                            result: want_result.then(|| e.memory_result.clone()),
                            mutating: e.mutating,
                        },
                    )
                })
                .collect()
        };
        pending.sort_by_key(|(order, _)| *order);

        let mut out = Vec::new();
        for (_, p) in pending {
            if p.started {
                out.push(AgentMessage {
                    kind: Some(Kind::Started(AttemptStarted {
                        attempt_id: p.id.clone(),
                    })),
                });
            }
            let mut next = cursor.log_next.get(&p.id).copied().unwrap_or(0);
            while let Some((first, lines)) = p.logs.batch_from(next, MAX_BATCH_LINES) {
                next = first + lines.len() as u64;
                out.push(AgentMessage {
                    kind: Some(Kind::Log(AttemptLog {
                        attempt_id: p.id.clone(),
                        first_sequence: first,
                        lines,
                    })),
                });
            }
            cursor.log_next.insert(p.id.clone(), next);

            if let Some(state) = p.snapshots.take() {
                out.push(AgentMessage {
                    kind: Some(Kind::StateSnapshot(AttemptStateSnapshot {
                        attempt_id: p.id.clone(),
                        state: Some(state),
                    })),
                });
            }

            if let Some(memory) = p.result {
                let result = match memory {
                    Some(r) => Some(r),
                    None => self.load_result(&p.id, p.mutating),
                };
                if let Some(r) = result {
                    out.push(AgentMessage {
                        kind: Some(Kind::Result(r)),
                    });
                }
                cursor.results_sent.insert(p.id);
            }
        }
        out
    }

    fn load_result(&self, id: &str, mutating: bool) -> Option<AttemptResult> {
        match self.read_stored(id).map(|r| r.map(|r| r.to_result())) {
            Ok(Some(Ok(r))) => Some(r),
            other => {
                tracing::error!(attempt = %id, "the stored result is unreadable ({other:?})");
                let outcome = if mutating {
                    Outcome::Uncertain
                } else {
                    Outcome::Failed
                };
                Some(result(
                    id,
                    outcome,
                    "the agent lost the attempt's stored result",
                ))
            }
        }
    }
}

/// How often a stored result whose read failed is read again, and the wait before the first retry, doubled each time.
const READ_RETRIES: u32 = 4;
const READ_BACKOFF: Duration = Duration::from_millis(50);

impl AttemptManager {
    /// Reads a stored result, again after a short wait while the read fails on I/O, for at most about three quarters of a
    /// second. A file that is gone or corrupt is not read again: that is no passing failure. The fallback a failed read
    /// leads to is acknowledged and the stored result then deleted, so a read that would work a moment later must not
    /// lose the result it holds.
    fn read_stored(&self, id: &str) -> Result<Option<OutboxRecord>> {
        let mut wait = READ_BACKOFF;
        for _ in 0..READ_RETRIES {
            match self.outbox.get(id) {
                Err(e) if e.downcast_ref::<std::io::Error>().is_some() => {
                    tracing::warn!(attempt = %id, "reading the stored result failed ({e:#}); trying again");
                    std::thread::sleep(wait);
                    wait *= 2;
                }
                other => return other,
            }
        }
        self.outbox.get(id)
    }
}

/// Runs blocking disk work on tokio's blocking pool.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| anyhow::anyhow!("a blocking task failed: {e}"))?
}

/// Leave 1 MiB for the AgentMessage envelope and future fields.
const MAX_RESULT_BYTES: usize = crate::connection::MAX_MESSAGE_BYTES - 1024 * 1024;

fn bound_result(result: &mut AttemptResult, mutating: bool) {
    let bytes = result.encoded_len();
    if bytes <= MAX_RESULT_BYTES {
        return;
    }
    let outputs = result.outputs_json.len();
    let artifacts: usize = result.artifacts.iter().map(|a| a.content.len()).sum();
    result.outcome = if mutating {
        Outcome::Uncertain
    } else {
        Outcome::Failed
    } as i32;
    result.outputs_json = "{}".into();
    result.error = format!(
        "result too large: protobuf={bytes} bytes, outputs={outputs} bytes, artifacts={artifacts} bytes, limit={MAX_RESULT_BYTES} bytes"
    );
    result.artifacts.retain(|a| a.name == state::ARTIFACT);
    if result.encoded_len() > MAX_RESULT_BYTES {
        result.artifacts.clear();
    }
}

/// Whether an assignment may change infrastructure: the server's word when it gives one, which
/// can make a playbook that only verifies a read, and the agent's own table for an older server.
/// The server cannot make a read of an action that always changes.
fn effective_mutating(assignment: &Assignment) -> bool {
    let (executor, action) = (&assignment.executor, &assignment.action);
    assignment
        .mutating
        .unwrap_or_else(|| executors::is_mutating(executor, action))
        || executors::always_changes(executor, action)
}

fn result(id: &str, outcome: Outcome, error: &str) -> AttemptResult {
    AttemptResult {
        attempt_id: id.to_owned(),
        outcome: outcome as i32,
        outputs_json: "{}".to_owned(),
        error: error.to_owned(),
        artifacts: Vec::new(),
    }
}

fn failed(id: &str, error: &str) -> AttemptResult {
    result(id, Outcome::Failed, error)
}

fn outcome_word(outcome: Outcome) -> &'static str {
    match outcome {
        Outcome::Succeeded => "succeeded",
        Outcome::Failed => "failed",
        Outcome::Uncertain => "uncertain",
        Outcome::Cancelled => "cancelled",
        Outcome::Unspecified => "ended",
    }
}

#[cfg(test)]
mod tests;
