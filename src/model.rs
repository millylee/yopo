use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    pub id: String,
    pub space_id: String,
    pub parent_id: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
    pub title: String,
    pub url: String,
    pub sort: f64,
    pub deleted_at: Option<i64>,
}

pub type Tree = BTreeMap<String, Node>;
pub const PUBLIC: &str = "public";
pub const PUBLIC_NAME: &str = "公共空间";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Space {
    pub id: String,
    pub name: String,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct Change {
    pub before: Option<Node>,
    pub after: Node,
}

pub fn check_id(id: &str) -> Result<()> {
    ensure!(
        (1..=128).contains(&id.len())
            && id
                .bytes()
                .all(|x| x.is_ascii_alphanumeric() || matches!(x, b'-' | b'_')),
        "ID 格式不正确"
    );
    Ok(())
}

pub fn validate(tree: &Tree, spaces: &[Space]) -> Result<()> {
    ensure!(tree.len() <= 50000, "书签库超过 50000 个节点");
    let mut ids = HashSet::new();
    for s in spaces {
        check_id(&s.id)?;
        ensure!(
            ids.insert(s.id.as_str()) && !s.name.trim().is_empty() && s.name.len() <= 256,
            "空间名称无效或 ID 重复"
        );
    }
    for (id, n) in tree {
        check_id(id)?;
        ensure!(
            id == &n.id && ids.contains(n.space_id.as_str()),
            "节点与空间不匹配"
        );
        ensure!(
            n.title.len() <= 4096 && n.sort.is_finite(),
            "标题过长或排序值无效"
        );
        match n.kind.as_str() {
            "bookmark" => {
                ensure!(n.url.len() <= 16384, "网址过长");
                let u = url::Url::parse(&n.url).context("无法识别网址")?;
                // Bookmark URLs are opaque user content. Provider endpoints
                // have their own stricter validation in remote.rs.
                ensure!(
                    matches!(u.scheme(), "http" | "https") && u.has_host(),
                    "仅支持有效的 HTTP(S) 网址"
                );
            }
            "folder" => ensure!(n.url.is_empty(), "文件夹不能带网址"),
            _ => bail!("不支持的节点类型"),
        }
        let mut parent = n.parent_id.as_ref();
        let mut depth = 0;
        while let Some(key) = parent {
            depth += 1;
            ensure!(
                depth <= 128 && key != id,
                "书签目录存在循环引用或超过 128 层"
            );
            let p = tree.get(key).context("父目录不存在")?;
            ensure!(
                p.kind == "folder" && p.space_id == n.space_id,
                "无效的父目录或跨空间移动"
            );
            ensure!(
                p.deleted_at.is_none() || n.deleted_at.is_some(),
                "父目录已删除，请先恢复父目录"
            );
            parent = p.parent_id.as_ref();
        }
    }
    Ok(())
}

// Independent changes commute. Parent + sibling order constitute one location.
pub fn field<T: PartialEq + Clone>(base: &T, left: &T, right: &T) -> Result<T> {
    if left == right || right == base {
        Ok(left.clone())
    } else if left == base {
        Ok(right.clone())
    } else {
        bail!("存在并发修改，请核对两个版本")
    }
}
pub fn merge_node(base: Option<&Node>, current: Option<&Node>, incoming: &Node) -> Result<Node> {
    let Some(cur) = current else {
        ensure!(base.is_none(), "原节点已不存在，不能直接覆盖");
        return Ok(incoming.clone());
    };
    if cur == incoming {
        return Ok(cur.clone());
    }
    let b = base.context("节点 ID 已存在，不能覆盖")?;
    ensure!(
        cur.id == b.id
            && cur.id == incoming.id
            && cur.kind == b.kind
            && cur.kind == incoming.kind
            && cur.space_id == b.space_id
            && cur.space_id == incoming.space_id,
        "不允许更换节点身份或跨空间写入"
    );
    if b == cur {
        return Ok(incoming.clone());
    }
    if b == incoming {
        return Ok(cur.clone());
    }
    if cur.deleted_at.is_some() && incoming.deleted_at.is_some() && b.deleted_at.is_none() {
        return Ok(cur.clone());
    }
    ensure!(
        cur.deleted_at == incoming.deleted_at && b.deleted_at == cur.deleted_at,
        "删除与编辑冲突，请先核对书签"
    );
    let loc = |n: &Node| (n.parent_id.clone(), n.sort);
    let (parent_id, sort) = field(&loc(b), &loc(cur), &loc(incoming))?;
    Ok(Node {
        title: field(&b.title, &cur.title, &incoming.title)?,
        url: field(&b.url, &cur.url, &incoming.url)?,
        parent_id,
        sort,
        ..cur.clone()
    })
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Snapshot {
    pub schema: u32,
    pub space: Space,
    pub nodes: Tree,
    // Older libraries could contain a user-created space with the same ID.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub builtin: bool,
}

pub fn check_removals(removed: usize, live: usize) -> Result<()> {
    ensure!(
        removed == 0
            || (removed < live && removed <= 50 && (live < 10 || removed * 10 <= live * 3)),
        "远端将移除 {removed} 个条目，已暂停自动合并，请核对后选择版本"
    );
    Ok(())
}

// Compare only complete trees independently added since the common ancestor.
// The parent ID anchors the location. Child counts in the preorder sequence
// retain folder boundaries, while new IDs and absolute sort keys are immaterial.
#[derive(PartialEq, Eq, Hash)]
struct Addition<'a> {
    parent: Option<&'a str>,
    preorder: Vec<(&'a str, &'a str, &'a str, usize)>,
}

fn additions<'a>(side: &'a Tree, base: &Tree, other: &Tree) -> HashSet<Addition<'a>> {
    let fresh = |n: &Node| !base.contains_key(&n.id) && !other.contains_key(&n.id);
    let roots: Vec<_> = side
        .values()
        .filter(|n| {
            n.deleted_at.is_none()
                && fresh(n)
                && n.parent_id.as_ref().is_none_or(|p| {
                    base.contains_key(p)
                        && other
                            .get(p)
                            .is_some_and(|parent| parent.deleted_at.is_none())
                })
        })
        .collect();
    if roots.is_empty() {
        return HashSet::new();
    }
    let mut children: HashMap<&str, Vec<&Node>> = HashMap::new();
    for n in side.values().filter(|n| n.deleted_at.is_none()) {
        if let Some(parent) = n.parent_id.as_deref() {
            children.entry(parent).or_default().push(n);
        }
    }
    for group in children.values_mut() {
        group.sort_by(|a, b| {
            a.sort
                .partial_cmp(&b.sort)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.id.cmp(&b.id))
        });
    }
    roots
        .into_iter()
        .filter_map(|root| {
            let mut stack = vec![root];
            let mut preorder = Vec::new();
            while let Some(n) = stack.pop() {
                // Moving a pre-existing child into a new folder isn't an import.
                if !fresh(n) {
                    return None;
                }
                let group = children.get(n.id.as_str()).map_or(&[][..], Vec::as_slice);
                preorder.push((
                    n.kind.as_str(),
                    n.title.as_str(),
                    n.url.as_str(),
                    group.len(),
                ));
                stack.extend(group.iter().rev().copied());
            }
            Some(Addition {
                parent: root.parent_id.as_deref(),
                preorder,
            })
        })
        .collect()
}

impl Snapshot {
    pub fn check(&self, id: &str) -> Result<()> {
        ensure!(
            self.schema == 1 && self.space.id == id,
            "远端空间 ID 或数据版本不匹配"
        );
        ensure!(
            self.builtin == (id == PUBLIC) && (!self.builtin || self.space.name == PUBLIC_NAME),
            "公共空间 ID 与旧版自建空间冲突，已停止同步，请先核对数据"
        );
        validate(&self.nodes, std::slice::from_ref(&self.space))
    }

    pub fn reconcile(&self, base: Option<&Self>, remote: &Self) -> Result<Self> {
        // Bundle::read validated the wire tree. After aligning transfers a new
        // parent may still be on only one side, so check the merged tree below.
        ensure!(self.space.id == remote.space.id, "空间 ID 不匹配");
        let mut out = self.clone();
        if let Some(base) = base {
            ensure!(
                base.nodes
                    .keys()
                    .all(|k| self.nodes.contains_key(k) && remote.nodes.contains_key(k)),
                "书签异常缺失，已暂停同步"
            );
            let local = additions(&self.nodes, &base.nodes, &remote.nodes);
            ensure!(
                local.is_empty()
                    || local.is_disjoint(&additions(&remote.nodes, &base.nodes, &self.nodes)),
                "两端在同一位置独立添加了内容相同的书签或文件夹，请核对后选择版本"
            );
            out.space.name = field(&base.space.name, &self.space.name, &remote.space.name)?;
        } else if self.nodes.is_empty() {
            out.space.name = remote.space.name.clone();
        } else {
            ensure!(
                remote.nodes.is_empty() || self == remote,
                "首次连接两端均有数据，已暂停覆盖"
            );
        }
        let mut removed = 0;
        let live = self
            .nodes
            .values()
            .filter(|n| n.deleted_at.is_none())
            .count();
        for (id, other) in &remote.nodes {
            let merged = merge_node(
                base.and_then(|s| s.nodes.get(id)),
                self.nodes.get(id),
                other,
            )?;
            if merged.deleted_at.is_some()
                && self.nodes.get(id).is_some_and(|n| n.deleted_at.is_none())
            {
                removed += 1;
            }
            out.nodes.insert(id.clone(), merged);
        }
        check_removals(removed, live)?;
        out.check(&self.space.id)?;
        Ok(out)
    }
}
