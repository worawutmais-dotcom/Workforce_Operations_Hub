import 'dart:io';

import 'package:employee_mobile/pwa_release.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('exposes the installed PWA release label without APK metadata', () {
    expect(kPwaVersionName, '1.0.18');
  });

  test('does not expose internal pay multipliers in the employee calendar', () {
    final source = File('lib/main.dart').readAsStringSync();

    expect(source, isNot(contains('×N = ค่าแรงพิเศษ')));
    expect(source, isNot(contains('_multBadge(')));
    expect(source, isNot(contains("'ค่าแรงวันนี้'")));
    expect(source, isNot(contains('Admin เปิด OT ×')));
  });
}
