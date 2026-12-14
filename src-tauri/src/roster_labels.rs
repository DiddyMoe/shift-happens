//! Staff documents can use only the captured display name. Disambiguate
//! matches across the whole roster, including when rendering a short sample.
use crate::{error::AppResult, text::stable_text_order_key};
use sqlx::{Sqlite, Transaction};
use std::collections::{BTreeMap, BTreeSet};

pub enum Source {
    Assignments,
    Published,
    Reopened,
}

#[derive(PartialEq)]
pub struct Labels(BTreeMap<String, BTreeMap<String, usize>>);

fn key(name: &str) -> String {
    stable_text_order_key(&name.split_whitespace().collect::<Vec<_>>().join(" "))
}

impl Labels {
    pub async fn read(
        tx: &mut Transaction<'_, Sqlite>,
        id: &str,
        source: Source,
    ) -> AppResult<Self> {
        // A name is at most 120 Unicode scalars. Keep oversized legacy text
        // out of this lookup and leave it to the normal export budget checks.
        let sql = match source {
            Source::Assignments => "SELECT DISTINCT assigned_employee_id,employee_display_name_snapshot
                FROM schedule_assignments WHERE schedule_id=? AND open_shift=0 AND assigned_employee_id IS NOT NULL
                AND length(CAST(assigned_employee_id AS BLOB)) BETWEEN 1 AND 480
                AND length(CAST(employee_display_name_snapshot AS BLOB)) BETWEEN 1 AND 480",
            Source::Published => "SELECT DISTINCT employee_id,employee_name FROM published_slots
                WHERE schedule_id=? AND employee_id IS NOT NULL AND employee_name IS NOT NULL",
            Source::Reopened => "SELECT DISTINCT employee_id,employee_name FROM reopened_roster
                WHERE schedule_id=? AND employee_id IS NOT NULL AND employee_name IS NOT NULL",
        };
        let names = sqlx::query_as::<_, (String, String)>(sql)
            .bind(id)
            .fetch_all(&mut **tx)
            .await?;
        Ok(Self::from_names(names))
    }

    pub fn from_names(names: impl IntoIterator<Item = (String, String)>) -> Self {
        let mut groups = BTreeMap::<String, BTreeSet<String>>::new();
        for (id, name) in names {
            groups.entry(key(&name)).or_default().insert(id);
        }
        let mut used: BTreeSet<_> = groups.keys().cloned().collect();
        let mut labels = BTreeMap::new();
        for (name, ids) in groups {
            if ids.len() < 2 {
                continue;
            }
            let mut number = 0;
            let mut people = BTreeMap::new();
            for id in ids {
                loop {
                    number += 1;
                    if used.insert(format!("{name} #{number}")) {
                        break;
                    }
                }
                people.insert(id, number);
            }
            labels.insert(name, people);
        }
        Self(labels)
    }

    pub fn apply(&self, id: &str, name: &mut String) {
        if !self.0.is_empty()
            && let Some(n) = self.0.get(&key(name)).and_then(|people| people.get(id))
        {
            name.push_str(&format!(" #{n}"));
        }
    }
}
