/* Chalkline Notifications v5
 * Group likes only. Comments, replies, follows, reposts and saves stay individual.
 * Uses the existing Supabase schema; no migrations or triggers.
 */
(function (root) {
  "use strict";
  const esc = v => String(v == null ? "" : v).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const uniq = a => [...new Set((a || []).filter(Boolean))];
  const normType = t => ({
    reposted:"repost", retweet:"repost", share:"repost",
    saved:"save", bookmark:"save", bookmarked:"save",
    comment_like:"like"
  }[String(t || "").toLowerCase()] || String(t || "").toLowerCase());

  function dedupeDuplicateReplies(rows) {
    const replies = (rows || []).filter(r => normType(r.type) === "reply");
    const richer = new Set(replies.filter(r => r.comment_id).map(r => [r.actor_id,r.post_id,r.created_at].join("|")));
    return (rows || []).filter(r => normType(r.type) !== "reply" || r.comment_id || !richer.has([r.actor_id,r.post_id,r.created_at].join("|")));
  }

  function groupNotifications(rows, lookups) {
    const maps = lookups || {}, profiles = maps.profiles || {}, posts = maps.posts || {}, comments = maps.comments || {};
    const cleaned = dedupeDuplicateReplies(rows || []), groups = new Map();
    cleaned.forEach(row => {
      const type = normType(row.type);
      const key = type === "like" ? `like:${row.post_id || row.id}` : `${type}:single:${row.id}`;
      if (!groups.has(key)) groups.set(key, {
        key, type, post_id: row.post_id || null, institution_id: row.institution_id || null,
        notifications: [], actors: [], latest: row.created_at, unread: false,
        post_preview: null, comment_preview: "", data: row.data || {}
      });
      const g = groups.get(key);
      g.notifications.push(row);
      if (new Date(row.created_at || 0) > new Date(g.latest || 0)) g.latest = row.created_at;
      if (row.institution_id) g.institution_id = row.institution_id;
      if (row.comment_id && comments[row.comment_id]) g.comment_preview = comments[row.comment_id].body || "";
    });
    return [...groups.values()].map(g => {
      g.actors = uniq(g.notifications.map(n => n.actor_id)).map(id => {
        const p = profiles[id] || {};
        return { id, full_name:p.full_name || "Someone", username:p.username || "",
          avatar_url:p.avatar_url || null,
          institution_id:p.verified_institution_id || p.institution_id || null, course:p.course || "" };
      });
      g.unread = g.notifications.some(n => !n.read_at);
      g.post_preview = posts[g.post_id] || null;
      g.total = g.notifications.length;
      g.actor = g.actors[0] || null;
      return g;
    }).sort((a,b) => new Date(b.latest || 0) - new Date(a.latest || 0));
  }

  function create(config) {
    if (!config || !config.supabase || !config.state) throw new Error("Notifications module requires supabase and state.");
    const sb=config.supabase, S=config.state, cb=config.callbacks || {}, helpers=config.helpers || {};
    const escape=helpers.esc || esc;
    const ago=helpers.ago || (d => {
      const m=Math.max(0,Math.floor((Date.now()-new Date(d).getTime())/60000));
      return m<1?"now":m<60?m+"m ago":m<1440?Math.floor(m/60)+"h ago":Math.floor(m/1440)+"d ago";
    });
    S.notificationFilter=S.notificationFilter || "all";
    S.notificationGroups=S.notificationGroups || [];
    S.notificationProfiles=S.notificationProfiles || {};
    S.notificationPosts=S.notificationPosts || {};
    S.notificationComments=S.notificationComments || {};

    function avatar(person, extra="") {
      const name=person && person.full_name || "Student", url=person && person.avatar_url;
      if (url && /^(https?:|data:image\/)/i.test(url))
        return `<span class="n-avatar ${extra}"><img src="${escape(url)}" alt="${escape(name)}" loading="lazy"></span>`;
      const initials=name.split(/\s+/).filter(Boolean).slice(0,2).map(x=>x[0]).join("").toUpperCase();
      return `<span class="n-avatar n-avatar-fallback ${extra}" aria-label="${escape(name)}">${escape(initials || "?")}</span>`;
    }
    function svg(path, cls="") { return `<span class="n-action-icon ${cls}" aria-hidden="true">${path}</span>`; }
    const icons={
      follow:svg('<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.2"/><path d="M5.5 20c.6-3.5 2.8-5.4 6.5-5.4s5.9 1.9 6.5 5.4"/></svg>','n-follow-icon'),
      repost:svg('<svg viewBox="0 0 24 24"><path d="m7 7 3-3 3 3M10 4v9a4 4 0 0 0 4 4h3M17 17l-3 3-3-3M14 20v-9a4 4 0 0 0-4-4H7"/></svg>','n-repost-icon'),
      save:svg('<svg viewBox="0 0 24 24"><path d="M6 4.5h12v16l-6-4-6 4z"/></svg>','n-save-icon'),
      announcement:svg('<svg viewBox="0 0 24 24"><path d="m3 9 9-5 9 5-9 5-9-5Zm3 2v5c3.7 2.7 8.3 2.7 12 0v-5M21 9v6"/></svg>','n-school-icon')
    };
    function actorLine(actor, verb) { return `<span class="n-copy"><strong>${escape(actor && actor.full_name || "Someone")}</strong> ${verb}</span>`; }
    function likeNames(actors) {
      const names=actors.map(a=>a.full_name || "Someone"), first=names[0] || "Someone", rest=names.length-1;
      return rest ? `${escape(first)} and ${rest} ${rest===1?"other":"others"} liked your post` : `${escape(first)} liked your post`;
    }
    function postPreview(g) {
      const p=(g.post_preview && (g.post_preview.body || g.post_preview.content)) || "";
      const s=String(p).trim(); return s ? `<div class="n-preview">${escape(s.length>112?s.slice(0,109)+"…":s)}</div>` : "";
    }
    function renderOne(g) {
      const a=g.actor || g.actors[0] || {full_name:"Someone"};
      const time=`<time class="n-time">${escape(ago(g.latest))}</time>`;
      const unread=g.unread?'<i class="n-unread" aria-label="Unread"></i>':'';
      const preview=postPreview(g);
      let leading, body, action="";
      if (g.type === "like") {
        leading=svg('<span aria-hidden="true">❤️</span>','n-like-icon');
        const stack=g.actors.slice(0,4).map(p=>avatar(p)).join("")+(g.actors.length>4?`<span class="n-avatar n-more">+${g.actors.length-4}</span>`:"");
        body=`<div class="n-like-avatars">${stack}</div><div class="n-copy">${likeNames(g.actors)}</div>${preview}${time}`;
      } else if (g.type === "comment" || g.type === "reply") {
        leading=avatar(a,"n-primary-avatar");
        const verb=g.type === "reply" ? "replied to your comment" : "commented on your post";
        const comment=g.comment_preview || (g.data && (g.data.comment || g.data.body || g.data.text)) || "";
        body=`${actorLine(a,verb)}${comment?`<div class="n-preview n-comment-preview">${escape(comment.length>112?comment.slice(0,109)+"…":comment)}</div>`:preview}${time}`;
      } else if (g.type === "follow") {
        leading=icons.follow; body=`${actorLine(a,"started following you")}${time}`;
        if (!(S.flw && S.flw.has(a.id))) action=`<button type="button" class="n-follow-back" data-a="follow" data-id="${escape(a.id)}">Follow back</button>`;
      } else if (g.type === "repost") {
        leading=icons.repost; body=`${actorLine(a,"reposted your post")}${preview}${time}`;
      } else if (g.type === "save") {
        leading=icons.save; body=`${actorLine(a,"saved your post")}${preview}${time}`;
      } else if (g.type === "announcement") {
        leading=icons.announcement; body=`<div class="n-school-label">${escape((g.data && (g.data.school_name || g.data.institution_name)) || "School announcement")}</div><div class="n-copy">${escape((g.data && (g.data.title || g.data.body)) || "A new announcement has been posted.")}</div>${time}`;
      } else if (g.type === "mention") {
        leading=avatar(a,"n-primary-avatar"); body=`${actorLine(a,"mentioned you")}${preview}${time}`;
      } else {
        leading=svg('<svg viewBox="0 0 24 24"><path d="M12 4v16M4 12h16"/></svg>','n-school-icon');
        body=`<div class="n-copy">${escape((g.data && g.data.title) || "New Chalkline activity")}</div>${time}`;
      }
      return `<article role="button" tabindex="0" class="n-row${g.unread?" is-unread":""}" data-a="notif-row" data-key="${escape(g.key)}"><div class="n-leading">${leading}</div><div class="n-row-content">${body}</div>${action}${unread}</article>`;
    }
    function visibleGroups() {
      const f=S.notificationFilter || "all";
      return (S.notificationGroups || []).filter(g=>{
        if(f==="mentions") return g.type==="mention";
        if(f==="campus") {
          const mine=S.me && (S.me.verified_institution_id || S.me.institution_id);
          return g.type==="announcement" || (!!mine && (g.institution_id===mine || g.actors.some(a=>a.institution_id===mine)));
        }
        return true;
      });
    }
    function render() {
      const filters=[["all","All"],["mentions","Mentions"],["campus","My Campus"]];
      const bar=`<div class="n-filterbar" role="tablist">${filters.map(([k,l])=>`<button type="button" role="tab" aria-selected="${S.notificationFilter===k}" class="${S.notificationFilter===k?"is-active":""}" data-a="notif-filter" data-id="${k}">${l}</button>`).join("")}</div>`;
      const groups=visibleGroups();
      return `<section class="notifications-module">${bar}<div class="n-list">${groups.length?groups.map(renderOne).join(""):'<div class="n-empty">No notifications yet.</div>'}</div></section>`;
    }
    async function hydrate(rows) {
      const notes=rows || S.notes || [], ids=uniq(notes.map(r => r.actor_id)), postIds=uniq(notes.map(r => r.post_id)), commentIds=uniq(notes.map(r => r.comment_id));
      const jobs=[];
      if(ids.length) jobs.push(sb.from("profiles").select("id,full_name,username,avatar_url,institution_id,verified_institution_id,course").in("id",ids).then(x=>["profiles",x]));
      if(postIds.length) jobs.push(sb.from("posts").select("id,body,content").in("id",postIds).then(x=>["posts",x]));
      if(commentIds.length) jobs.push(sb.from("comments").select("id,body").in("id",commentIds).then(x=>["comments",x]));
      const results=await Promise.all(jobs);
      results.forEach(([kind,res])=>{ if(res && !res.error) (res.data||[]).forEach(r=>{
        if(kind==="profiles") S.notificationProfiles[r.id]=r;
        if(kind==="posts") S.notificationPosts[r.id]=r;
        if(kind==="comments") S.notificationComments[r.id]=r;
      }); });
      S.notificationGroups=groupNotifications(notes,{profiles:S.notificationProfiles,posts:S.notificationPosts,comments:S.notificationComments});
      return S.notificationGroups;
    }
    async function load(limit) {
      const {data,error}=await sb.from("notifications").select("*").order("created_at",{ascending:false}).limit(limit||200);
      if(error){if(cb.onError)cb.onError(error);return {data:null,error};}
      S.notes=data||[]; await hydrate(S.notes); if(cb.onChange)cb.onChange(); return {data:S.notificationGroups,error:null};
    }
    async function openGroup(key) {
      const g=(S.notificationGroups||[]).find(x=>x.key===key); if(!g)return;
      const ids=g.notifications.filter(n=>!n.read_at).map(n=>n.id);
      if(ids.length){
        const now=new Date().toISOString();
        const {error}=await sb.from("notifications").update({read_at:now}).in("id",ids);
        if(error){if(cb.onError)cb.onError(error);return;}
        g.notifications.forEach(n=>n.read_at=now); g.unread=false;
        S.notes=(S.notes||[]).map(n=>ids.includes(n.id)?{...n,read_at:now}:n);
        if(cb.onChange)cb.onChange();
      }
      if(g.post_id && cb.onOpenPost) await cb.onOpenPost(g.post_id,g.type!=="like");
      else if(g.type==="follow" && g.actor && cb.onOpenProfile) await cb.onOpenProfile(g.actor.id);
      else if(g.type==="announcement" && cb.onAnnouncement) await cb.onAnnouncement();
      else if(g.type==="platform" && cb.onPlatformUpdate) await cb.onPlatformUpdate();
    }
    function setFilter(f){if(["all","mentions","campus"].includes(f)){S.notificationFilter=f;if(cb.onChange)cb.onChange();}}
    async function markAllRead(){
      const ids=(S.notes||[]).filter(n=>!n.read_at).map(n=>n.id);
      if(!ids.length)return;
      const now=new Date().toISOString();
      const {error}=await sb.from("notifications").update({read_at:now}).in("id",ids);
      if(error){if(cb.onError)cb.onError(error);return;}
      S.notes=S.notes.map(n=>({...n,read_at:now}));
      S.notificationGroups.forEach(g=>{g.unread=false;g.notifications.forEach(n=>n.read_at=now);});
      if(cb.onChange)cb.onChange();
    }
    return {load,hydrate,render,setFilter,openGroup,markAllRead,refreshIfChanged:()=>load(200),visibleGroups};
  }
  root.ChalklineNotifications={create,groupNotifications,dedupeDuplicateReplies,normType};
})(window);
