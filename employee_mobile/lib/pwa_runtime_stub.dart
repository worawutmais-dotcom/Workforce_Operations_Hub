import 'package:flutter/foundation.dart';

bool get isIosPwaBrowser => false;

bool get isPwaStandalone => false;

/// Native builds do not need browser network events. Keep the same API as the
/// web runtime so app chrome can be platform-neutral.
final ValueNotifier<bool> pwaNetworkOnline = ValueNotifier(true);

void refreshPwaNetworkState() {}
