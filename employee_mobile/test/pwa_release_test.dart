import 'dart:io';

import 'package:employee_mobile/pwa_release.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('exposes the installed PWA release label without APK metadata', () {
    expect(kPwaVersionName, '1.0.18');
  });

  test('shows OT multiplier and the admin-open status without pay amounts', () {
    final source = File('lib/main.dart').readAsStringSync();

    expect(source, isNot(contains('×N = ค่าแรงพิเศษ')));
    expect(source, contains('_otMultiplierBadge('));
    expect(source, contains('Admin เปิด OT ×'));
    expect(source, contains('เปิดทำงานวันหยุด'));
    expect(source, isNot(contains("'ค่าแรงวันนี้'")));
  });
}
