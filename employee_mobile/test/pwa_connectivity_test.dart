import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:employee_mobile/pwa_runtime.dart';
import 'package:employee_mobile/main.dart';

void main() {
  test('PWA exposes an online state and supports a manual retry check', () {
    expect(pwaNetworkOnline.value, isTrue);

    refreshPwaNetworkState();

    expect(pwaNetworkOnline.value, isTrue);
  });

  testWidgets('offline PWA tells the employee that live data is unavailable', (
    tester,
  ) async {
    final online = ValueNotifier(false);
    await tester.pumpWidget(
      MaterialApp(
        home: PwaOfflineBanner(
          online: online,
          child: const Scaffold(body: SizedBox.expand()),
        ),
      ),
    );

    expect(find.textContaining('ไม่มีอินเทอร์เน็ต'), findsOneWidget);
    expect(find.textContaining('ข้อมูลอาจยังไม่อัปเดต'), findsOneWidget);
    expect(find.text('ลองใหม่'), findsOneWidget);
  });
}
