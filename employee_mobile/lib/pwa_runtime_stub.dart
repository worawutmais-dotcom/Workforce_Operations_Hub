import 'package:flutter/foundation.dart';

bool get isIosPwaBrowser => false;

bool get isPwaStandalone => false;

/// Native builds do not need browser network events. Keep the same API as the
/// web runtime so app chrome can be platform-neutral.
final ValueNotifier<bool> pwaNetworkOnline = ValueNotifier(true);

void refreshPwaNetworkState() {}

/// Native builds use platform notifications, not the browser API. Keep the same
/// surface so shared app chrome stays platform-neutral.
String get pwaNotificationPermission => 'unsupported';

Future<String> requestPwaNotificationPermission() async => 'unsupported';
