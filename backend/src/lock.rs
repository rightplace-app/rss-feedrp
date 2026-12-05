//! L1 (desktop-design.md §23.3.9): the Node code serialized work with a
//! module-level queue per key; this is the same serialization through Core's
//! `lock.acquire` / `lock.release`.

use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

/// Run `action` while holding the lock `key`. The lock is released on every
/// path (a failed release is ignored: Core also releases at invocation end).
pub fn with_lock<T>(ctx: &Ctx, key: &str, action: impl FnOnce() -> Result<T, MethodError>) -> Result<T, MethodError> {
    let granted = ctx.op("lock.acquire", json!({ "key": key }))?;
    let lock_ref = granted.get("lockRef").cloned().unwrap_or(Value::Null);
    let outcome = action();
    let _ = ctx.op("lock.release", json!({ "lockRef": lock_ref }));
    outcome
}
