//! The Eye's advanced mind: a language model, either the person's own service (Claude, GPT, Gemini,
//! DeepSeek, with their own key) or the local Qwen3 model. Only called when the person chose advanced mode;
//! the key lives in Windows Credential Manager. Requests carry only what the person asked and the facts the
//! Eye gathered for it.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Claude,
    Gpt,
    Gemini,
    Deepseek,
    Local,
}

impl Provider {
    fn key_name(self) -> String {
        format!("ai/{}", serde_json::to_value(self).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default())
    }
    /// Where a service that speaks OpenAI's language answers.
    fn openai_base(self, local_port: u16) -> &'static str {
        match self {
            Provider::Gpt => "https://api.openai.com/v1",
            Provider::Gemini => "https://generativelanguage.googleapis.com/v1beta/openai",
            Provider::Deepseek => "https://api.deepseek.com/v1",
            Provider::Local => {
                let _ = local_port;
                "http://127.0.0.1:18792/v1"
            }
            Provider::Claude => "",
        }
    }
}

pub fn save_key(p: Provider, key: &str) -> Result<(), String> {
    crate::router::vault::save_secret(&p.key_name(), key.trim())
}
pub fn has_key(p: Provider) -> bool {
    p == Provider::Local || crate::router::vault::load_secret(&p.key_name()).is_some_and(|k| !k.is_empty())
}
pub fn forget_key(p: Provider) {
    crate::router::vault::forget_secret(&p.key_name());
}
/// A natural voice for the Eye's answer (OpenAI's speech model, with the GPT key the person gave the Eye):
/// MP3 bytes. Only when someone turned the natural voice on — it costs a little of that key's money.
pub fn speech(text: &str, uk: bool) -> Result<Vec<u8>, String> {
    let k = key(Provider::Gpt)?;
    let body = json!({
        "model": "gpt-4o-mini-tts",
        "voice": "nova",
        "input": text.chars().take(3000).collect::<String>(),
        "response_format": "mp3",
        "instructions": if uk { "Говори українською природно, спокійно й дружньо, як уважний помічник удома." } else { "Speak naturally, calmly and kindly, like an attentive helper at home." },
    });
    let mut r = ureq::Agent::config_builder().timeout_global(Some(std::time::Duration::from_secs(60))).http_status_as_error(false).build().new_agent()
        .post("https://api.openai.com/v1/audio/speech")
        .header("Authorization", &format!("Bearer {k}"))
        .send_json(&body)
        .map_err(|e| e.to_string())?;
    if r.status().as_u16() >= 400 {
        return Err(format!("tts {}", r.status().as_u16()));
    }
    r.body_mut().with_config().limit(20_000_000).read_to_vec().map_err(|e| e.to_string())
}

/// The model looks at a photo (a JPEG, base64) and answers `prompt` about it, in Markdown. A local model or
/// DeepSeek cannot see: "no-vision".
pub fn see(p: Provider, model: &str, prompt: &str, jpeg_b64: &str) -> Result<String, String> {
    if matches!(p, Provider::Local | Provider::Deepseek) {
        return Err("no-vision".into());
    }
    let k = key(p)?;
    let a = agent();
    if p == Provider::Claude {
        let body = json!({ "model": model, "max_tokens": 1200, "messages": [{ "role": "user", "content": [
            { "type": "image", "source": { "type": "base64", "media_type": "image/jpeg", "data": jpeg_b64 } },
            { "type": "text", "text": prompt },
        ] }] });
        let v = read(a.post("https://api.anthropic.com/v1/messages").header("x-api-key", &k).header("anthropic-version", "2023-06-01").send_json(&body).map_err(|e| e.to_string())?)?;
        return Ok(v["content"].as_array().into_iter().flatten().filter_map(|c| c["text"].as_str()).collect::<Vec<_>>().join("\n"));
    }
    let body = json!({ "model": model, "messages": [{ "role": "user", "content": [
        { "type": "text", "text": prompt },
        { "type": "image_url", "image_url": { "url": format!("data:image/jpeg;base64,{jpeg_b64}") } },
    ] }] });
    let v = read(a.post(format!("{}/chat/completions", p.openai_base(0))).header("Authorization", &format!("Bearer {k}")).send_json(&body).map_err(|e| e.to_string())?)?;
    Ok(v["choices"][0]["message"]["content"].as_str().unwrap_or_default().to_string())
}

fn key(p: Provider) -> Result<String, String> {
    if p == Provider::Local {
        return Ok(super::local::key().to_string());
    }
    crate::router::vault::load_secret(&p.key_name()).filter(|k| !k.is_empty()).ok_or_else(|| "nokey".to_string())
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder().timeout_global(Some(std::time::Duration::from_secs(90))).http_status_as_error(false).build().into()
}

fn read(mut resp: ureq::http::Response<ureq::Body>) -> Result<Value, String> {
    let status = resp.status().as_u16();
    let body: Value = resp.body_mut().read_json().map_err(|e| format!("read: {e}"))?;
    if status >= 400 {
        let msg = body["error"]["message"].as_str().or(body["error"].as_str()).or(body[0]["error"]["message"].as_str()).unwrap_or("").to_string();
        return Err(format!("http {status}: {msg}"));
    }
    Ok(body)
}

/// The models a service offers, by id.
pub fn models(p: Provider) -> Result<Vec<String>, String> {
    let k = key(p)?;
    let a = agent();
    let body = if p == Provider::Claude {
        read(a.get("https://api.anthropic.com/v1/models").header("x-api-key", &k).header("anthropic-version", "2023-06-01").call().map_err(|e| e.to_string())?)?
    } else {
        read(a.get(format!("{}/models", p.openai_base(0))).header("Authorization", format!("Bearer {k}")).call().map_err(|e| e.to_string())?)?
    };
    let mut ids: Vec<String> = body["data"].as_array().into_iter().flatten().filter_map(|m| m["id"].as_str().map(|s| s.trim_start_matches("models/").to_string())).collect();
    ids.sort();
    Ok(ids)
}

/// A tool the model may ask for: name, what it does, its arguments as JSON Schema.
#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct Tool {
    pub name: String,
    pub description: String,
    pub parameters: Value,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct Message {
    /// "user", "assistant" or "tool".
    pub role: String,
    pub content: String,
    /// For a tool's result: the call it answers.
    #[serde(default)]
    pub call: Option<String>,
    /// For an assistant turn that asked for tools.
    #[serde(default)]
    pub calls: Vec<Call>,
}

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
pub struct Call {
    pub id: String,
    pub name: String,
    pub args: Value,
}

#[derive(Serialize, Clone, Debug)]
pub struct Reply {
    pub text: String,
    pub calls: Vec<Call>,
}

/// One turn of conversation, with the tools the Eye has.
pub fn chat(p: Provider, model: &str, system: &str, messages: &[Message], tools: &[Tool]) -> Result<Reply, String> {
    let r = chat_once(p, model, system, messages, tools);
    // The local model ran out of graphics memory mid-answer (a long talk fills its cache): it starts again
    // with less of itself on the card, and the question is asked once more.
    if p == Provider::Local && r.as_ref().is_err_and(|e| super::local::out_of_card_memory(e)) && super::local::shrink() {
        // The model is read in again: up to about two minutes while it loads.
        let mut again = chat_once(p, model, system, messages, tools);
        for _ in 0..40 {
            match &again {
                Err(e) if !super::local::out_of_card_memory(e) => {
                    std::thread::sleep(std::time::Duration::from_secs(3));
                    again = chat_once(p, model, system, messages, tools);
                }
                _ => break,
            }
        }
        return again;
    }
    r
}

fn chat_once(p: Provider, model: &str, system: &str, messages: &[Message], tools: &[Tool]) -> Result<Reply, String> {
    let k = key(p)?;
    let a = agent();
    if p == Provider::Claude {
        let msgs: Vec<Value> = messages
            .iter()
            .map(|m| match m.role.as_str() {
                "tool" => json!({ "role": "user", "content": [{ "type": "tool_result", "tool_use_id": m.call.clone().unwrap_or_default(), "content": m.content }] }),
                "assistant" if !m.calls.is_empty() => {
                    let mut parts: Vec<Value> = if m.content.is_empty() { vec![] } else { vec![json!({ "type": "text", "text": m.content })] };
                    parts.extend(m.calls.iter().map(|c| json!({ "type": "tool_use", "id": c.id, "name": c.name, "input": c.args })));
                    json!({ "role": "assistant", "content": parts })
                }
                r => json!({ "role": r, "content": m.content }),
            })
            .collect();
        let tools: Vec<Value> = tools.iter().map(|t| json!({ "name": t.name, "description": t.description, "input_schema": t.parameters })).collect();
        let body = json!({ "model": model, "max_tokens": 1500, "system": system, "messages": msgs, "tools": tools });
        let v = read(a.post("https://api.anthropic.com/v1/messages").header("x-api-key", &k).header("anthropic-version", "2023-06-01").send_json(&body).map_err(|e| e.to_string())?)?;
        let mut reply = Reply { text: String::new(), calls: vec![] };
        for part in v["content"].as_array().into_iter().flatten() {
            match part["type"].as_str() {
                Some("text") => reply.text.push_str(part["text"].as_str().unwrap_or("")),
                Some("tool_use") => reply.calls.push(Call { id: part["id"].as_str().unwrap_or("").into(), name: part["name"].as_str().unwrap_or("").into(), args: part["input"].clone() }),
                _ => {}
            }
        }
        return Ok(reply);
    }
    let mut msgs = vec![json!({ "role": "system", "content": system })];
    for m in messages {
        msgs.push(match m.role.as_str() {
            "tool" => json!({ "role": "tool", "tool_call_id": m.call.clone().unwrap_or_default(), "content": m.content }),
            "assistant" if !m.calls.is_empty() => json!({
                "role": "assistant", "content": m.content,
                "tool_calls": m.calls.iter().map(|c| json!({ "id": c.id, "type": "function", "function": { "name": c.name, "arguments": c.args.to_string() } })).collect::<Vec<_>>()
            }),
            r => json!({ "role": r, "content": m.content }),
        });
    }
    let tools: Vec<Value> = tools.iter().map(|t| json!({ "type": "function", "function": { "name": t.name, "description": t.description, "parameters": t.parameters } })).collect();
    let mut body = json!({ "model": model, "messages": msgs, "tools": tools });
    if p == Provider::Local {
        // Qwen thinks aloud for minutes on a laptop card before it answers: the phone stops waiting, and the
        // thinking is thrown away anyway. The answer, without it.
        body["chat_template_kwargs"] = json!({ "enable_thinking": false });
        body["max_tokens"] = json!(1500);
    }
    let mut req = a.post(format!("{}/chat/completions", p.openai_base(0)));
    if !k.is_empty() {
        req = req.header("Authorization", format!("Bearer {k}"));
    }
    let v = read(req.send_json(&body).map_err(|e| e.to_string())?)?;
    let msg = &v["choices"][0]["message"];
    let mut text = msg["content"].as_str().unwrap_or("").to_string();
    // Qwen thinks aloud between <think> marks; only the answer is shown.
    if let Some(end) = text.find("</think>") {
        text = text[end + 8..].trim().to_string();
    }
    let calls = msg["tool_calls"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|c| Call {
            id: c["id"].as_str().unwrap_or("").into(),
            name: c["function"]["name"].as_str().unwrap_or("").into(),
            args: c["function"]["arguments"].as_str().and_then(|s| serde_json::from_str(s).ok()).unwrap_or(Value::Null),
        })
        .collect();
    Ok(Reply { text, calls })
}
