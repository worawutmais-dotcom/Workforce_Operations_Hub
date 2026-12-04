import 'package:flutter/foundation.dart';
import 'dart:js_interop';
import 'package:web/web.dart' as web;

bool get isIosPwaBrowser => defaultTargetPlatform == TargetPlatform.iOS;

bool get isPwaStandalone =>
    web.window.matchMedia('(display-mode: standalone)').matches;

/// Browser online/offline events are the only reliable signal available to a
/// hosted PWA without adding a native-only connectivity dependency.
final ValueNotifier<bool> pwaNetworkOnline = _createNetworkNotifier();

void refreshPwaNetworkState() {
  pwaNetworkOnline.value = web.window.navigator.onLine;
}

/// Browser notification permission: 'granted' | 'denied' | 'default', or
/// 'unsupported' when the Notification API is unavailable.
String get pwaNotificationPermission {
  try {
    return web.Notification.permission;
  } catch (_) {
    return 'unsupported';
  }
}

/// Prompts for notification permission and returns the resulting state. A
/// browser only shows the prompt from the 'default' state; a prior denial
/// resolves immediately to 'denied'.
Future<String> requestPwaNotificationPermission() async {
  try {
    final result = await web.Notification.requestPermission().toDart;
    return result.toDart;
  } catch (_) {
    return 'unsupported';
  }
}

ValueNotifier<bool> _createNetworkNotifier() {
  final notifier = ValueNotifier<bool>(web.window.navigator.onLine);
  web.window.addEventListener(
    'online',
    ((web.Event _) => refreshPwaNetworkState()).toJS,
  );
  web.window.addEventListener(
    'offline',
    ((web.Event _) => refreshPwaNetworkState()).toJS,
  );
  return notifier;
}
