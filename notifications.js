/* Chalkline Notifications Module
 * Incremental classic-script module. It does not create a Supabase client,
 * alter database objects, or change other Chalkline features.
 */
(function (root) {
  "use strict";

  const safe = (value) => String(value == null ? "" : value)
    .replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[ch]));

  const unique = (items) => [...new Set((items || []).filter(Boolean))];

  function dedupeDuplicateReplies(rows) {
    const replyRows = rows.filter((row) => row.type === "reply");
    const hasCommentId = new Set(
      replyRows
        .filter((row) => row.comment_id)
        .map((row) => [row.actor_id, row.post_id, row.created_at].join("|"))
    );

    return rows.filter((row) => {
      if (row.type !== "reply" || row.comment_id) return true;
      const key = [row.actor_id, row.post_id, row.created_at].join("|");
      // The current database has two reply triggers. When both create the
      // same event, keep the richer row carrying comment_id.
      return !hasCommentId.has(key);
    });
  }

  function groupNotifications(rows, lookups) {
    const maps = lookups || {};
    const profiles = maps.profiles || {};
    const comments = maps.comments || {};
    const posts = maps.posts || {};
    const cleaned = dedupeDuplicateReplies(rows || []);
    const groups = new Map();

    cleaned.forEach((row) => {
      let key;
      if (row.type === "like" || row.type === "comment") {
        key = row.type + ":post:" + (row.post_id || row.id);
      } else if (row.type === "reply") {
        const comment = row.comment_id ? comments[row.comment_id] : null;
        const rootId = comment
          ? (comment.root_id || comment.parent_id || comment.reply_to_id || comment.id)
          : null;
        // Never merge replies whose thread cannot be established.
        key = rootId
          ? "reply:thread:" + (row.post_id || "") + ":" + rootId
          : "reply:single:" + row.id;
      } else {
        key = row.type + ":single:" + row.id;
      }

      if (!groups.has(key)) {
        groups.set(key, {
          key,
          type: row.type,
          post_id: row.post_id || null,
          thread_id: null,
          institution_id: row.institution_id || null,
          notifications: [],
          actors: [],
          latest: row.created_at,
          read_at: row.read_at || null,
          post_preview: null,
          comment_preview: null,
          data: row.data || {}
        });
      }

      const group = groups.get(key);
      group.notifications.push(row);
      if (new Date(row.created_at).getTime() > new Date(group.latest).getTime()) {
        group.latest = row.created_at;
      }
      if (!row.read_at) group.read_at = null;
      if (row.institution_id) group.institution_id = row.institution_id;

      if (row.type === "reply" && row.comment_id) {
        const comment = comments[row.comment_id];
        if (comment) {
          group.thread_id = comment.root_id || comment.parent_id || comment.reply_to_id || comment.id;
          group.comment_preview = group.comment_preview || comment.body || "";
        }
      }
    });

    const result = [...groups.values()].map((group) => {
      const actorMap = new Map();
      group.notifications
        .slice()
        .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
        .forEach((row) => {
          if (!row.actor_id) return;
          const profile = profiles[row.actor_id] || {};
          actorMap.set(row.actor_id, {
            id: row.actor_id,
            full_name: profile.full_name || "Someone",
            avatar_url: profile.avatar_url || null,
            institution_id: profile.institution_id || null
          });
        });
      group.actors = [...actorMap.values()];
      group.unread = group.notifications.some((row) => !row.read_at);
      group.post_preview = posts[group.post_id] || null;
      group.total = group.notifications.length;
      return group;
    });

    return result.sort((a, b) => new Date(b.latest) - new Date(a.latest));
  }

  function create(config) {
    if (!config || !config.supabase || !config.state) {
      throw new Error("Notifications module requires supabase and state.");
    }

    const sb = config.supabase;
    const S = config.state;
    const helpers = config.helpers || {};
    const callbacks = config.callbacks || {};
    const esc = helpers.esc || safe;
    const ago = helpers.ago || ((date) => {
      const minutes = Math.max(0, Math.floor((Date.now() - new Date(date)) / 60000));
      return minutes < 1 ? "now" : minutes < 60 ? minutes + "m" :
        minutes < 1440 ? Math.floor(minutes / 60) + "h" :
        Math.floor(minutes / 1440) + "d";
    });

    S.notificationFilter = S.notificationFilter || "all";
    S.notificationGroups = S.notificationGroups || [];
    S.notificationProfiles = S.notificationProfiles || {};
    S.notificationPosts = S.notificationPosts || {};
    S.notificationComments = S.notificationComments || {};

    function profileFor(id) {
      return S.notificationProfiles[id] || {
        full_name: (S.names && S.names[id]) || "Someone",
        avatar_url: (S.avs && S.avs[id]) || null
      };
    }

    function avatarHTML(person) {
      const name = person.full_name || "Someone";
      const url = person.avatar_url;
      if (url && /^https?:\/\//i.test(url)) {
        return `<span class="n-avatar"><img src="${esc(url)}" alt="${esc(name)}" loading="lazy"></span>`;
      }
      const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("");
      let hash = 0;
      for (const char of name) hash += char.charCodeAt(0);
      const colors = ["#0F5F35", "#2F7D5B", "#B4472E", "#6B5BD6", "#C08A00", "#1F6F8B"];
      return `<span class="n-avatar n-avatar-fallback" style="--avatar-color:${colors[hash % colors.length]}">${esc(initials || "?")}</span>`;
    }

    function iconFor(type) {
      const icon = {
        like: "♥",
        comment: "▤",
        reply: "↩",
        follow: "＋",
        announcement: "🎓",
        platform: "◈",
        mention: "@"
      }[type] || "•";
      return `<span class="n-icon n-icon-${esc(type)}" aria-hidden="true">${icon}</span>`;
    }

    async function hydrate(rows) {
      const notifications = rows || S.notes || [];
      const actorIds = unique(notifications.map((row) => row.actor_id));
      const postIds = unique(notifications
        .filter((row) => ["like", "comment", "reply", "mention"].includes(row.type))
        .map((row) => row.post_id));
      const commentIds = unique(notifications.map((row) => row.comment_id));

      const tasks = [];
      if (actorIds.length) {
        tasks.push(
          sb.from("profiles")
            .select("id,full_name,avatar_url,institution_id")
            .in("id", actorIds)
            .then((result) => ({ kind: "profiles", result }))
        );
      }
      if (postIds.length) {
        tasks.push(
          sb.from("posts")
            .select("id,body")
            .in("id", postIds)
            .then((result) => ({ kind: "posts", result }))
        );
      }
      if (commentIds.length) {
        tasks.push(
          sb.from("comments")
            .select("id,parent_id,reply_to_id,post_id,body,author_id")
            .in("id", commentIds)
            .then((result) => ({ kind: "comments", result }))
        );
      }

      const results = await Promise.all(tasks);
      const commentsById = {};
      results.forEach(({ kind, result }) => {
        if (result && result.error) return;
        (result && result.data || []).forEach((row) => {
          if (kind === "profiles") {
            S.notificationProfiles[row.id] = row;
            if (S.names) S.names[row.id] = row.full_name;
            if (S.avs) S.avs[row.id] = row.avatar_url || null;
          } else if (kind === "posts") {
            S.notificationPosts[row.id] = row;
          } else if (kind === "comments") {
            commentsById[row.id] = row;
            S.notificationComments[row.id] = row;
          }
        });
      });

      // Resolve one parent level so replies to replies still group by the
      // original conversation root instead of by the immediate reply.
      const parentIds = unique(Object.values(commentsById)
        .map((row) => row.parent_id || row.reply_to_id));
      const missingParents = parentIds.filter((id) => !S.notificationComments[id]);
      if (missingParents.length) {
        const { data } = await sb.from("comments")
          .select("id,parent_id,reply_to_id,post_id,body,author_id")
          .in("id", missingParents);
        (data || []).forEach((row) => { S.notificationComments[row.id] = row; });
      }

      Object.keys(S.notificationComments).forEach((id) => {
        const row = S.notificationComments[id];
        const parentId = row.parent_id || row.reply_to_id;
        const parent = parentId ? S.notificationComments[parentId] : null;
        row.root_id = parent
          ? (parent.parent_id || parent.reply_to_id || parent.id)
          : (parentId || row.id);
      });

      S.notificationGroups = groupNotifications(notifications, {
        profiles: S.notificationProfiles,
        comments: S.notificationComments,
        posts: S.notificationPosts
      });
      return S.notificationGroups;
    }

    async function load(limit) {
      const { data, error } = await sb.from("notifications")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(limit || 200);
      if (error) {
        if (callbacks.onError) callbacks.onError(error);
        return { data: null, error };
      }
      S.notes = data || [];
      await hydrate(S.notes);
      if (callbacks.onChange) callbacks.onChange();
      return { data: S.notificationGroups, error: null };
    }

    function visibleGroups() {
      const filter = S.notificationFilter || "all";
      return (S.notificationGroups || []).filter((group) => {
        if (filter === "mentions") return group.type === "mention";
        if (filter === "campus") {
          if (group.type === "announcement") return true;
          if (group.institution_id &&
              group.institution_id === (S.me && (S.me.verified_institution_id || S.me.institution_id))) return true;
          return group.actors.some((actor) =>
            actor.institution_id &&
            actor.institution_id === (S.me && (S.me.verified_institution_id || S.me.institution_id))
          );
        }
        return true;
      });
    }

    function actorSentence(group) {
      const names = group.actors.map((actor) => actor.full_name || "Someone");
      const shown = names.slice(0, 3);
      const others = Math.max(0, names.length - shown.length);
      let people = shown.length <= 1 ? (shown[0] || "Someone") :
        shown.length === 2 ? shown[0] + " and " + shown[1] :
        shown.slice(0, -1).join(", ") + " and " + shown[shown.length - 1];
      if (others) people += " and " + others + (others === 1 ? " other" : " others");
      return people;
    }

    function previewText(group) {
      if (group.type === "reply" && group.comment_preview) return group.comment_preview;
      return group.post_preview && group.post_preview.body || "";
    }

    function groupCopy(group) {
      const people = actorSentence(group);
      const count = group.actors.length;
      if (group.type === "like") return count > 1
        ? `${people} liked your post`
        : `${people} liked your post`;
      if (group.type === "comment") return `${people} commented on your post`;
      if (group.type === "reply") return `${people} replied to your comment`;
      if (group.type === "follow") return `${people} started following you`;
      if (group.type === "announcement") return "New school announcement";
      if (group.type === "platform") return "New Chalkline update";
      if (group.type === "mention") return `${people} mentioned you`;
      return "New activity";
    }

    function renderGroup(group) {
      const people = group.actors.slice(0, 3);
      const stack = people.length
        ? `<span class="n-avatar-stack">${people.map(avatarHTML).join("")}${group.actors.length > 3
            ? `<span class="n-avatar n-avatar-more">+${group.actors.length - 3}</span>` : ""}</span>`
        : iconFor(group.type);

      const text = group.type === "announcement"
        ? esc((group.data && group.data.title) || "Your school has shared an announcement.")
        : group.type === "platform"
          ? esc((group.data && group.data.title) || "There is a new Chalkline update.")
          : esc(groupCopy(group));

      const preview = previewText(group);
      const previewHTML = preview
        ? `<span class="n-preview">${esc(preview.length > 120 ? preview.slice(0, 117) + "…" : preview)}</span>`
        : "";

      const latestActor = group.actors[group.actors.length - 1];
      const followButton = group.type === "follow" && latestActor &&
        !(S.flw && S.flw.has(latestActor.id))
        ? `<button class="n-follow" data-a="follow" data-id="${esc(latestActor.id)}">Follow back</button>`
        : "";

      const unreadClass = group.unread ? " is-unread" : "";
      const myInstitution = S.me && (S.me.verified_institution_id || S.me.institution_id);
      const isCampusActivity = !!myInstitution && (
        group.institution_id === myInstitution ||
        group.actors.some((actor) => actor.institution_id === myInstitution)
      );
      const institution = isCampusActivity ? `<span class="n-campus-tag">My Campus</span>` : "";

      return `<article class="n-card${unreadClass}">
        <button class="n-card-main" data-a="notif-open" data-id="${esc(group.key)}" aria-label="${text}">
          ${stack}
          <span class="n-copy"><span class="n-copy-text">${text}</span>${institution}
            <span class="n-time">${ago(group.latest)}${group.unread ? " · New" : ""}</span>
            ${previewHTML}
          </span>
          ${group.unread ? '<span class="n-unread-dot" aria-hidden="true"></span>' : ""}
        </button>
        ${followButton}
      </article>`;
    }

    function render() {
      const filters = [
        ["all", "All"],
        ["mentions", "Mentions"],
        ["campus", "My Campus"]
      ];
      const tabs = `<div class="n-filterbar" role="tablist" aria-label="Notification filters">${
        filters.map(([key, label]) =>
          `<button type="button" role="tab" aria-selected="${S.notificationFilter === key}"
            class="${S.notificationFilter === key ? "is-active" : ""}"
            data-a="notif-filter" data-id="${key}">${label}</button>`
        ).join("")
      }</div>`;

      const groups = visibleGroups();
      const cards = groups.map(renderGroup).join("");
      const empty = S.notificationFilter === "mentions"
        ? "No mentions yet. When someone mentions you, it will appear here."
        : S.notificationFilter === "campus"
          ? "No campus activity yet."
          : "You're all caught up. New activity will appear here.";

      return `<section class="notifications-module">${tabs}${
        cards || `<div class="n-empty"><b>Nothing to show yet</b><span>${empty}</span></div>`
      }</section>`;
    }

    function setFilter(filter) {
      if (!["all", "mentions", "campus"].includes(filter)) return;
      S.notificationFilter = filter;
      if (callbacks.onChange) callbacks.onChange();
    }

    async function openGroup(key) {
      const group = (S.notificationGroups || []).find((item) => item.key === key);
      if (!group) return;

      const unreadIds = group.notifications.filter((row) => !row.read_at).map((row) => row.id);
      if (unreadIds.length) {
        const now = new Date().toISOString();
        const { error } = await sb.from("notifications")
          .update({ read_at: now })
          .in("id", unreadIds);
        if (!error) {
          S.notes = (S.notes || []).map((row) =>
            unreadIds.includes(row.id) ? { ...row, read_at: now } : row
          );
          group.notifications.forEach((row) => { row.read_at = now; });
          group.unread = false;
          if (callbacks.onChange) callbacks.onChange();
        }
      }

      if (["like", "comment", "reply", "mention"].includes(group.type) && group.post_id) {
        if (callbacks.onOpenPost) await callbacks.onOpenPost(group.post_id, group.type !== "like");
      } else if (group.type === "follow" && group.actors[0] && callbacks.onOpenProfile) {
        await callbacks.onOpenProfile(group.actors[0].id);
      } else if (group.type === "announcement") {
        if (callbacks.onOpenAnnouncement) await callbacks.onOpenAnnouncement();
      } else if (group.type === "platform") {
        if (callbacks.onOpenPlatformUpdate) await callbacks.onOpenPlatformUpdate();
      }
    }

    async function markAllRead() {
      const unreadIds = (S.notes || []).filter((row) => !row.read_at).map((row) => row.id);
      if (!unreadIds.length) return;
      if (callbacks.markAllReadRpc) {
        const { error } = await callbacks.markAllReadRpc();
        if (error) {
          if (callbacks.onError) callbacks.onError(error);
          return;
        }
      } else {
        const now = new Date().toISOString();
        const { error } = await sb.from("notifications")
          .update({ read_at: now })
          .in("id", unreadIds);
        if (error) {
          if (callbacks.onError) callbacks.onError(error);
          return;
        }
      }
      const now = new Date().toISOString();
      S.notes = (S.notes || []).map((row) => row.read_at ? row : { ...row, read_at: now });
      (S.notificationGroups || []).forEach((group) => {
        group.unread = false;
        group.notifications.forEach((row) => { row.read_at = row.read_at || now; });
      });
      if (callbacks.onChange) callbacks.onChange();
    }

    async function refreshIfChanged() {
      const { data, error } = await sb.from("notifications")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(200);
      if (error || !data) return false;
      const signature = (rows) => rows.map((row) =>
        [row.id, row.read_at || ""].join(":")
      ).join("|");
      if (signature(data) === signature(S.notes || [])) return false;
      S.notes = data;
      await hydrate(data);
      if (callbacks.onChange) callbacks.onChange();
      return true;
    }

    return {
      load,
      hydrate,
      render,
      setFilter,
      openGroup,
      markAllRead,
      refreshIfChanged,
      visibleGroups
    };
  }

  root.ChalklineNotifications = {
    create,
    groupNotifications,
    dedupeDuplicateReplies
  };
})(window);
