import type { MessageKey } from "../index";

export const notifications: Partial<Record<MessageKey, string>> = {
  "notifications.errLoad": "Could not load the notifications",
  "notifications.errReadOne": "Could not mark the notification",
  "notifications.errReadAll": "Could not mark the notifications",
  "notifications.aria": "Notifications",
  "notifications.ariaNew": "Notifications, {count} new",
  "notifications.titleNew": "Notifications: {count} new",
  "notifications.head": "NOTIFICATIONS",
  "notifications.readAll": "Read all",
  "notifications.loading": "Loading the notifications…",
  "notifications.empty": "No notifications yet. Team messages, important announcements and account changes will appear here.",
  "notifications.newMark": " · new",
  "notifications.markRead": "Mark as read",
};
