import 'dart:io';

import 'package:employee_mobile/pwa_release.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('exposes the installed PWA release label without APK metadata', () {
    final pubspec = File('pubspec.yaml').readAsStringSync();
    expect(pubspec, contains('version: $kPwaVersionName+'));
  });

  test('shows OT multiplier and the admin-open status without pay amounts', () {
    final source = File('lib/main.dart').readAsStringSync();

    expect(source, isNot(contains('×N = ค่าแรงพิเศษ')));
    expect(source, contains('_otMultiplierBadge('));
    expect(source, contains('ร้านเปิด OT ×'));
    expect(source, contains('เปิดทำงานวันหยุด'));
    expect(source, isNot(contains("'ค่าแรงวันนี้'")));
  });

  test('leave form offers sick and personal leave only', () {
    final source = File('lib/main.dart').readAsStringSync();
    expect(source, contains("const types = ['ลาป่วย', 'ลากิจ'];"));
    expect(source, isNot(contains('ลาพักร้อน')));
    expect(source, isNot(contains('ลาอื่น')));
  });

  test('keeps the Work Time calendar typography compact on a phone', () {
    final source = File('lib/main.dart').readAsStringSync();
    final workTimeSource = source.substring(
      source.indexOf('class _MonthCalendarState'),
      source.indexOf('class _RequestsPage'),
    );

    expect(workTimeSource, contains('fontSize: 17,'));
    expect(workTimeSource, contains('fontSize: 14,'));
    expect(workTimeSource, isNot(contains('fontSize: 19,')));
  });

  test('shows an OT multiplier only for a date explicitly opened by Admin', () {
    final source = File('lib/main.dart').readAsStringSync();
    final workTimeSource = source.substring(
      source.indexOf('class _MonthCalendarState'),
      source.indexOf('class _RequestsPage'),
    );

    expect(workTimeSource, contains('if (ot == 0 && adminOtOpen'));
    expect(
      workTimeSource,
      contains('final showOtMultiplier = adminOtOpen && multiplier > 1;'),
    );
    expect(
      workTimeSource,
      contains('final otLabel = adminOtOpen && multiplier > 1'),
    );
    expect(workTimeSource, contains(r"'OT ×$multiplierText'"));
    expect(
      workTimeSource,
      isNot(contains(r"'OT ×$multiplierText ตามนโยบายวันทำงาน'")),
    );
  });
}
