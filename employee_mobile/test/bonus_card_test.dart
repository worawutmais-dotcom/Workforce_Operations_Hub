import 'package:employee_mobile/main.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  Future<double> show(
    WidgetTester tester,
    Map<String, dynamic> bonus, {
    double width = 288,
  }) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Center(
            child: SizedBox(width: width, child: BonusCard(bonus)),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    return tester.getSize(find.byType(BonusCard)).height;
  }

  testWidgets('every level shows the next step and no money, compactly', (
    tester,
  ) async {
    for (var level = 1; level <= 4; level++) {
      final bonus = {
        'level': level,
        'amount': 200 + 100 * level,
        'status': 'eligible',
      };
      await show(tester, bonus);
      // The test font is about twice as wide as the real one, so the height
      // is measured where the note still fits on one line.
      final height = await show(tester, bonus, width: 780);
      expect(find.text('LV$level'), findsOneWidget);
      expect(find.textContaining('฿'), findsNothing);
      expect(find.bySemanticsLabel('ระดับ $level จาก 4'), findsOneWidget);
      expect(
        find.text(
          level == 4
              ? 'ระดับสูงสุดแล้ว รักษาไว้นะ'
              : 'ครบเดือนหน้า ขึ้นเป็น LV${level + 1}',
        ),
        findsOneWidget,
      );
      expect(height, lessThan(100));
    }
  });

  testWidgets('late, absent and mid-month starters are told why', (
    tester,
  ) async {
    await show(tester, {'level': 0, 'amount': 0, 'status': 'late'});
    expect(find.textContaining('฿'), findsNothing);
    expect(find.textContaining('มาสาย'), findsOneWidget);
    await show(tester, {'level': 0, 'amount': 0, 'status': 'absent'});
    expect(find.textContaining('ขาดงาน'), findsOneWidget);
    await show(tester, {'status': 'waiting', 'partial': true});
    expect(find.text('เริ่มนับเดือนเต็มเดือนแรก'), findsOneWidget);
    await show(tester, {'status': 'waiting'});
    expect(find.text('รอข้อมูลการลงเวลา'), findsOneWidget);
  });
}
