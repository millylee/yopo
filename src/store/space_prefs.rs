//! Present local preferences to both clients. Never put these fields in the
//! provider's snapshots, and never retire the native IDs when hiding a space.
use super::{Library, public_conflict, revision};
use crate::model::PUBLIC;
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::collections::HashSet;

pub(super) fn list(db: &Connection) -> Result<Vec<Value>> {
    let mut query = db.prepare(
        "SELECT s.id,s.name,coalesce(p.icon,''),coalesce(p.color,''),coalesce(p.archived,0)
         FROM spaces s LEFT JOIN space_preferences p ON p.space_id=s.id
         ORDER BY p.position IS NULL,p.position,s.rowid",
    )?;
    let spaces = query.query_map([], |r| {
        let mut row = json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?});
        let icon: String = r.get(2)?;
        let color: String = r.get(3)?;
        if !icon.is_empty() {
            row["icon"] = json!(icon);
        }
        if !color.is_empty() {
            row["color"] = json!(color);
        }
        if r.get::<_, bool>(4)? {
            row["archived"] = json!(true);
        }
        Ok(row)
    })?;
    Ok(spaces.collect::<rusqlite::Result<_>>()?)
}

pub(super) fn appearance(db: &Connection, id: &str, req: &Value) -> Result<()> {
    let text = |k: &str| {
        req.get(k)
            .map(|v| v.as_str().context("颜色或图标格式无效"))
            .transpose()
    };
    let icon = text("icon")?.map(str::trim);
    let color = text("color")?;
    if icon.is_none() && color.is_none() {
        return Ok(());
    }
    if let Some(icon) = icon {
        ensure!(
            icon.chars().count() <= 16 && !icon.chars().any(char::is_control),
            "图标仅支持 16 个字符以内的单行文本或表情"
        );
    }
    if let Some(color) = color {
        ensure!(
            color.is_empty()
                || (color.len() == 7
                    && color.starts_with('#')
                    && color[1..].bytes().all(|b| b.is_ascii_hexdigit())),
            "颜色应为 #RRGGBB 格式"
        );
    }
    db.execute(
        "INSERT OR IGNORE INTO space_preferences(space_id) VALUES(?)",
        [id],
    )?;
    db.execute("UPDATE space_preferences SET icon=coalesce(?1,icon), color=coalesce(?2,color) WHERE space_id=?3",
        params![icon,color,id])?;
    Ok(())
}

pub(super) fn edit(db: &Connection, lib: &mut Library, req: &Value) -> Result<()> {
    ensure!(
        req["revision"].as_i64() == Some(revision(db)?),
        "空间列表已变化，请刷新后重试"
    );
    let id = req["spaceId"].as_str().context("请选择空间")?;
    let builtin = !public_conflict(db)?;
    ensure!(
        !builtin || id != PUBLIC,
        "公共空间为内置空间，不能修改、排序或归档"
    );
    let space = lib
        .spaces
        .iter_mut()
        .find(|s| s.id == id)
        .context("空间不存在")?;
    ensure!(
        ["name", "icon", "color", "order", "archived"]
            .iter()
            .any(|key| req.get(key).is_some()),
        "没有可保存的空间设置"
    );
    if let Some(name) = req.get("name") {
        let name = name.as_str().context("空间名称无效")?.trim();
        ensure!(
            !name.is_empty() && name.len() <= 256 && !name.chars().any(char::is_control),
            "空间名称无效"
        );
        space.name = name.to_owned();
    }
    appearance(db, id, req)?;
    if let Some(order) = req.get("order") {
        let order: Vec<String> = serde_json::from_value(order.clone()).context("空间顺序无效")?;
        // Include archived spaces in the permutation to preserve their slot
        // when restored. New (including remotely discovered) spaces append.
        let expected: HashSet<_> = lib
            .spaces
            .iter()
            .filter(|s| !builtin || s.id != PUBLIC)
            .map(|s| &s.id)
            .collect();
        ensure!(
            order.len() == expected.len() && order.iter().collect::<HashSet<_>>() == expected,
            "空间列表不完整或有重复，请刷新后重试"
        );
        let mut st = db.prepare(
            "INSERT INTO space_preferences(space_id,position) VALUES(?1,?2)
            ON CONFLICT(space_id) DO UPDATE SET position=excluded.position",
        )?;
        for (index, key) in order.iter().enumerate() {
            st.execute(params![key, index as i64])?;
        }
    }
    if let Some(flag) = req.get("archived") {
        let archive = flag.as_bool().context("归档标记无效")?;
        if archive {
            ensure!(req["confirmed"] == true, "请先确认归档空间");
            let others = db
                .prepare(
                    "SELECT 1 FROM spaces s LEFT JOIN space_preferences p ON p.space_id=s.id
                 WHERE s.id!=? AND coalesce(p.archived,0)=0
                 AND s.id NOT IN (SELECT id FROM builtin_spaces)",
                )?
                .exists([id])?;
            ensure!(others, "至少保留一个未归档的个人空间");
        }
        db.execute(
            "INSERT INTO space_preferences(space_id,archived) VALUES(?1,?2)
            ON CONFLICT(space_id) DO UPDATE SET archived=excluded.archived",
            params![id, archive],
        )?;
    }
    Ok(())
}
