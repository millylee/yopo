//! Local application preferences. Never include these in a synced snapshot.
use crate::App;
use anyhow::{Result, ensure};
use rusqlite::Connection;
use serde_json::{Value, json};

#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub enum Locale {
    #[default]
    Simplified,
    Traditional,
    English,
}
impl Locale {
    pub fn parse(value: &str) -> Result<Self> {
        match value {
            "zh-CN" => Ok(Self::Simplified),
            "zh-TW" => Ok(Self::Traditional),
            "en" => Ok(Self::English),
            _ => anyhow::bail!("不支持的语言"),
        }
    }
    pub fn id(self) -> &'static str {
        match self {
            Self::Simplified => "zh-CN",
            Self::Traditional => "zh-TW",
            Self::English => "en",
        }
    }
    #[cfg(windows)]
    pub fn label<'a>(self, cn: &'a str, tw: &'a str, en: &'a str) -> &'a str {
        match self {
            Self::Simplified => cn,
            Self::Traditional => tw,
            Self::English => en,
        }
    }
}
pub fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_preferences(
      id INTEGER PRIMARY KEY CHECK(id=1),locale TEXT NOT NULL,sync_paused INTEGER NOT NULL
    ); INSERT OR IGNORE INTO app_preferences VALUES (1,'zh-CN',0);",
    )?;
    Ok(())
}
impl App {
    pub fn preferences(&self) -> Result<(Locale, bool)> {
        let (locale, paused): (String, bool) = self.db()?.query_row(
            "SELECT locale,sync_paused FROM app_preferences WHERE id=1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        Ok((Locale::parse(&locale)?, paused))
    }
    pub fn cloud_paused(&self) -> Result<bool> {
        self.preferences().map(|(_, paused)| paused)
    }
    pub fn update_preferences(&self, msg: &Value) -> Result<Value> {
        ensure!(
            msg.get("locale").is_some() || msg.get("syncPaused").is_some(),
            "请选择设置项"
        );
        let locale = msg
            .get("locale")
            .map(|x| Locale::parse(x.as_str().unwrap_or_default()))
            .transpose()?;
        let pause = msg
            .get("syncPaused")
            .map(|p| p.as_bool().ok_or_else(|| anyhow::anyhow!("无效的暂停状态")))
            .transpose()?;
        self.db()?.execute("UPDATE app_preferences SET locale=coalesce(?1,locale),sync_paused=coalesce(?2,sync_paused) WHERE id=1",rusqlite::params![locale.map(Locale::id),pause])?;
        if pause == Some(false) {
            self.sync_requested.notify_one()
        }
        Ok(json!({"ok":true}))
    }
}
