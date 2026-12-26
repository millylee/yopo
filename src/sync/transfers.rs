//! Match transfers by stable node ID in the shared file, before per-space
//! three-way reconciliation. A missing record alone is never a transfer.
use super::{Bundle, Library, Snapshot};
use anyhow::{Context, Result, ensure};
use rusqlite::Connection;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
pub(super) struct Moves {
    pub nodes: BTreeSet<String>,
    pub spaces: BTreeSet<String>,
}

impl Moves {
    // A second device may have moved and then deleted the same bookmark
    // while we were offline. Count against the original live population,
    // including regular deletions from the same space in this exchange.
    pub(super) fn check_removals(&self, before: &Library, after: &Library) -> Result<()> {
        if self.nodes.is_empty() {
            return Ok(());
        }
        let mut totals = BTreeMap::<&str, (usize, usize)>::new();
        for (id, node) in &before.nodes {
            if node.deleted_at.is_some() || !self.spaces.contains(&node.space_id) {
                continue;
            }
            let (live, removed) = totals.entry(&node.space_id).or_default();
            *live += 1;
            if after
                .nodes
                .get(id)
                .context("合并后缺少转移节点")?
                .deleted_at
                .is_some()
            {
                *removed += 1;
            }
        }
        for (live, removed) in totals.into_values() {
            crate::model::check_removals(removed, live)?;
        }
        Ok(())
    }
}

pub(super) fn align(db: &Connection, local: &mut Library, incoming: &mut Bundle) -> Result<Moves> {
    let mut moved = Moves::default();
    let owners = incoming.owners()?;
    let mut st = db.prepare(
        "SELECT space_id, base, conflict_tag IS NOT NULL FROM sync WHERE kind='inherit'",
    )?;
    let mut rows = st.query([])?;
    let mut shared = BTreeSet::new();
    let mut conflicts = BTreeSet::new();
    while let Some(row) = rows.next()? {
        let from: String = row.get(0)?;
        shared.insert(from.clone());
        if row.get::<_, bool>(2)? {
            conflicts.insert(from.clone());
        }
        let Some(raw) = row.get::<_, Option<String>>(1)? else {
            continue;
        };
        let base: Snapshot = serde_json::from_str(&raw)?;
        for (id, ancestor) in &base.nodes {
            let left = local.nodes.get(id);
            let right_id = owners.get(id);
            if left.is_none_or(|n| n.space_id == from) && right_id.is_none_or(|s| *s == from) {
                continue;
            }
            let left = left.context("本机缺失转移节点，已暂停同步")?;
            let right_id = right_id.context("远端缺失转移节点，已暂停同步")?;
            let right = incoming
                .spaces
                .get(right_id)
                .and_then(|s| s.nodes.get(id))
                .context("跨空间转移基准重复，已暂停同步")?;
            ensure!(
                left.kind == ancestor.kind
                    && right.kind == ancestor.kind
                    && (left == right || left == ancestor || right == ancestor),
                "跨空间转移与另一端修改冲突，已暂停同步，请核对两个版本"
            );
            let winner = if right == ancestor { left } else { right }.clone();
            let to = &winner.space_id;
            ensure!(
                to != &from && moved.nodes.insert(id.clone()),
                "跨空间转移基准不一致"
            );
            moved.spaces.insert(from.clone());
            moved.spaces.insert(to.clone());
            // Align the unchanged side with the one unambiguous move. A newly
            // discovered space is imported later with its full snapshot.
            if left.space_id != *to {
                if local.spaces.iter().any(|s| s.id == *to) {
                    local.nodes.insert(id.clone(), winner);
                } else {
                    local.nodes.remove(id);
                }
            } else if right_id != to {
                incoming
                    .spaces
                    .get_mut(right_id)
                    .context("远端原空间缺失")?
                    .nodes
                    .remove(id);
                if let Some(dest) = incoming.spaces.get_mut(to) {
                    dest.nodes.insert(id.clone(), winner);
                }
            }
        }
    }
    ensure!(
        moved.spaces.is_disjoint(&conflicts),
        "涉及转移的空间仍有未处理冲突"
    );
    for space in &local.spaces {
        ensure!(
            !moved.spaces.contains(&space.id) || shared.contains(&space.id),
            "转移涉及独立或仅本地空间，已停止同步"
        );
    }
    Ok(moved)
}
