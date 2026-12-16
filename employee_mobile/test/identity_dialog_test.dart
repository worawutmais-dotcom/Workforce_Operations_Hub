import 'package:employee_mobile/main.dart';
import 'package:employee_mobile/theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  for (final scale in [1.0, 1.4]) {
    testWidgets('identity layout and entry at scale $scale', (tester) async {
      tester.view.physicalSize = const Size(320, 640);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.pumpWidget(
        MaterialApp(
          theme: bvnTheme(Brightness.light),
          home: MediaQuery(
            data: MediaQueryData(
              size: const Size(320, 640),
              textScaler: TextScaler.linear(scale),
              viewInsets: const EdgeInsets.only(bottom: 240),
            ),
            child: Scaffold(
              body: EmployeeIdentityDialog(
                phone: '0800000000',
                last4: '',
                onSubmit: (_, _) async {},
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(find.text('0/13'), findsNothing);
      expect(find.text('10/10'), findsNothing);
      expect(
        tester.getTopLeft(find.text('เบอร์โทรศัพท์')).dy -
            tester.getBottomLeft(find.text('กรอกอีก 13 หลัก')).dy,
        greaterThanOrEqualTo(15),
      );
      expect(
        tester.widget<FilledButton>(find.byType(FilledButton)).onPressed,
        isNull,
      );
      await tester.enterText(
        find.byType(TextFormField).first,
        '123-4567890123',
      );
      await tester.pumpAndSettle();
      expect(find.text('ครบ 13 หลัก'), findsOneWidget);
      expect(
        tester.widget<FilledButton>(find.byType(FilledButton)).onPressed,
        isNotNull,
      );
      expect(tester.takeException(), isNull);
    });
  }
}
