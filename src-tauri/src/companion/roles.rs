//! Who may do what in the home (1.0). Every phone has a role, and the home's PC checks it on every request
//! by the phone's key — the phone never says its own role.
//!
//! - **admin**: everything — the whole home's settings, roles, groups, the router, any PC.
//! - **family**: sees the home (calm or alarm, devices, who is home), the conversations and the Eye; changes
//!   nothing of the system.
//! - **child**: the conversations, the Eye and its own presence; little of the home.
//! - **guest**: almost nothing: it is here, for a while.
//!
//! The home always keeps one admin: the last one cannot be demoted. A home left without one (the admin's
//! phone lost) gets a new admin only from the PC's own screen — someone sitting at the home's PC.
//!
//! **Invites**: an admin (on the PC or on the admin's phone) makes an invite with the role chosen beforehand.
//! Its QR code downloads the app from the home's PC and carries the invite; the new phone joins the home
//! with that role, no 6-digit code. An invite works once, for 24 hours.

use serde::{Deserialize, Serialize};

pub const ROLES: &[&str] = &["admin", "family", "child", "guest"];

/// Whether `role` may ask `route` of this PC.
pub fn allowed(role: &str, route: &str) -> bool {
    // Everyone paired may see that the home is there and talk.
    const ALL: &[&str] = &["/status", "/alerts", "/phones", "/message/send", "/ask", "/speak", "/look", "/presence", "/presence/set", "/events", "/members", "/whoami", "/frame"];
    // The family also sees the home's network and groups.
    const FAMILY: &[&str] = &["/home", "/home/groups:read", "/stories", "/games"];
    match role {
        "admin" => true,
        "family" => ALL.contains(&route) || FAMILY.contains(&route),
        "child" => matches!(route, "/phones" | "/message/send" | "/ask" | "/speak" | "/presence" | "/presence/set" | "/whoami"),
        "guest" => matches!(route, "/presence/set" | "/whoami"),
        _ => false,
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Invite {
    pub token: String,
    pub role: String,
    /// The name the admin gave the person ("Mum", "Kids' tablet").
    pub name: String,
    /// Valid until (s).
    pub until: i64,
}

impl Invite {
    pub fn new(role: &str, name: &str, now: i64) -> Result<Invite, String> {
        if !ROLES.contains(&role) {
            return Err("bad-role".into());
        }
        let token = link::b64(&super::secure_bytes(18));
        Ok(Invite { token, role: role.to_string(), name: name.trim().chars().filter(|c| !c.is_control()).take(40).collect(), until: now + 24 * 3600 })
    }
}

/// Takes a valid invite out of the list (it works once).
pub fn redeem(list: &mut Vec<Invite>, token: &str, now: i64) -> Option<Invite> {
    list.retain(|i| i.until > now);
    let at = list.iter().position(|i| !token.is_empty() && i.token == token)?;
    Some(list.remove(at))
}

/// A role change that would leave the home without an admin is refused.
pub fn can_change(roles_now: &[String], index: usize, to: &str) -> Result<(), String> {
    if !ROLES.contains(&to) {
        return Err("bad-role".into());
    }
    let admins = roles_now.iter().filter(|r| *r == "admin").count();
    if roles_now.get(index).map(String::as_str) == Some("admin") && to != "admin" && admins <= 1 {
        return Err("last-admin".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_role_reaches_only_its_own() {
        assert!(allowed("admin", "/act"));
        assert!(allowed("family", "/home") && allowed("family", "/ask") && !allowed("family", "/act") && !allowed("family", "/home/set"));
        assert!(!allowed("family", "/role/set") && !allowed("family", "/relay"));
        assert!(allowed("child", "/ask") && !allowed("child", "/home") && !allowed("child", "/status"));
        assert!(allowed("guest", "/presence/set") && !allowed("guest", "/ask"));
        assert!(!allowed("nobody", "/status"));
    }

    #[test]
    fn an_invite_works_once_and_not_after_a_day() {
        let mut list = vec![Invite::new("family", " Mum\n ", 100).unwrap()];
        assert_eq!(list[0].name, "Mum");
        let t = list[0].token.clone();
        assert!(redeem(&mut list, "nope", 200).is_none());
        assert_eq!(redeem(&mut list, &t, 200).map(|i| i.role), Some("family".into()));
        assert!(redeem(&mut list, &t, 200).is_none(), "once");
        let mut old = vec![Invite::new("guest", "", 0).unwrap()];
        let t = old[0].token.clone();
        assert!(redeem(&mut old, &t, 24 * 3600 + 1).is_none(), "a day at most");
        assert!(Invite::new("boss", "", 0).is_err());
    }

    #[test]
    fn the_home_keeps_one_admin() {
        let roles = vec!["admin".to_string(), "family".to_string()];
        assert_eq!(can_change(&roles, 0, "family").err().as_deref(), Some("last-admin"));
        assert!(can_change(&roles, 1, "admin").is_ok());
        let two = vec!["admin".to_string(), "admin".to_string()];
        assert!(can_change(&two, 0, "family").is_ok());
    }
}
