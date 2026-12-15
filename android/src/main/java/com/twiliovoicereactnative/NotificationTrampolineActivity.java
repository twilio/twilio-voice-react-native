package com.twiliovoicereactnative;

/**
 * Receives the content intent and Accept of the incoming call notification. This activity does not
 * show when locked, so SystemUI asks the user to unlock before a tap on the lock screen starts this
 * activity. The full-screen intent targets {@link NotificationFullScreenTrampolineActivity}
 * instead.
 */
public final class NotificationTrampolineActivity extends NotificationTrampoline { }
