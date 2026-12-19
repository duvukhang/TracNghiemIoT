# IoT Quiz Lab — Trắc nghiệm IoT (240 câu CLO1–CLO5)

Trang web ôn tập trắc nghiệm IoT được xây dựng từ toàn bộ **60 trang PDF** (240 câu hỏi, 960 phương án trả lời) kèm **cơ sở dữ liệu SQLite** và **giải thích chi tiết lỗi sai cho từng phương án sai**.

## Tính năng nổi bật

- **Cơ sở dữ liệu SQLite đầy đủ** (`data/iot_quiz.db`) cùng mã nguồn SQL chuẩn (`db/schema.sql`, `db/seed.sql`) gồm 6 bảng chuẩn hóa và 2 view thống kê (`v_clo_progress`, `v_wrong_questions`).
- **Giải thích chi tiết từng lỗi sai**: khi chọn sai đáp án, hệ thống hiển thị ngay:
  1. Vì sao phương án bạn vừa chọn là **sai** (`wrong_reason` riêng biệt cho từng đáp án nhiễu).
  2. Vì sao đáp án đúng là **chính xác** (`explanation`).
  3. **Mẹo ghi nhớ nhanh** (`tip`) và phần mở rộng so sánh toàn bộ 4 phương án.
- **2 chế độ làm bài**:
  - **Luyện tập**: hiện giải thích ngay sau mỗi câu, phù hợp học kiến thức & ôn từng CLO/chủ đề.
  - **Thi thử**: bấm giờ đếm ngược, cho phép đổi đáp án tự do, chấm điểm và phân tích chi tiết toàn bộ lỗi sai sau khi nộp bài (ẩn đáp án/giải thích trong lúc đang thi).
- **Ôn tập thông minh**: tự động lưu các câu sai vào mục **Ôn câu đang sai**, hỗ trợ **Cắm cờ**, **Đánh dấu sao**, **Ghi chú cá nhân**, lưu lịch sử mọi lượt làm bài và tiếp tục phiên đang dở.
- **Ngân hàng câu hỏi & Tra cứu**: tìm kiếm nhanh tiếng Việt, lọc theo CLO, chủ đề, mức độ, trạng thái đúng/sai/chưa làm.
- **Giao diện thân thiện**: hỗ trợ chế độ Sáng / Tối, responsive trên máy tính và điện thoại, phím tắt đầy đủ (`A`–`D` hoặc `1`–`4` chọn đáp án, `←`/`→`/`Enter` chuyển câu, `F` cắm cờ, `B` đánh dấu).
- **Xuất dữ liệu**: tải trực tiếp `schema.sql`, `iot_quiz_seed.sql` và `iot_questions_240.json` ngay trong mục **Lịch sử & DB**.

## Cấu trúc dự án

```text
├── server.js               # HTTP server + REST API (Node.js built-in node:sqlite)
├── package.json
├── data/
│   └── iot_quiz.db         # Cơ sở dữ liệu SQLite sẵn sàng sử dụng
├── db/
│   ├── schema.sql          # Định nghĩa bảng, khóa ngoại, index & view
│   ├── seed.sql            # Toàn bộ lệnh INSERT (18 CLO, 240 câu, 960 đáp án)
│   ├── clos.js             # Metadata 18 chuẩn đầu ra CLO1.1–CLO5.4
│   ├── init.js             # Script kiểm tra dữ liệu, khởi tạo DB & sinh seed.sql
│   └── questions/
│       ├── clo1.js         # Câu 1–50   (Trang 1–13)
│       ├── clo2.js         # Câu 51–98  (Trang 13–25)
│       ├── clo3.js         # Câu 99–145 (Trang 25–36)
│       ├── clo4.js         # Câu 146–194 (Trang 37–48)
│       └── clo5.js         # Câu 195–240 (Trang 49–60)
└── public/
    ├── index.html
    ├── styles.css
    └── app.js
```

## Cách chạy

Yêu cầu: **Node.js >= 22.5** (dự án dùng `node:sqlite` tích hợp sẵn, **không cần `npm install`**).

```bash
npm start
```

Sau đó mở trình duyệt tại: `http://127.0.0.1:3000`

### Các lệnh hữu ích khác

```bash
# Kiểm tra dữ liệu & đồng bộ lại DB + seed.sql (giữ nguyên tiến độ học)
npm run init-db

# Đặt lại DB từ đầu (xóa cả lịch sử làm bài & thống kê)
npm run reset-db
```

## Sơ đồ cơ sở dữ liệu

| Bảng / View | Mô tả |
| --- | --- |
| `clos` | 18 chuẩn đầu ra (`CLO1.1` → `CLO5.4`) thuộc 5 nhóm `CLO1` → `CLO5`. |
| `questions` | 240 câu hỏi: `clo_code`, `page_number`, `question_text`, `correct_option`, `explanation`, `tip`, `topic`, `difficulty`. |
| `options` | 960 phương án (4/câu): `question_id`, `label`, `content`, `is_correct`, `wrong_reason` (giải thích riêng cho từng đáp án sai). |
| `quiz_sessions` | Các phiên làm bài luyện tập/thi thử (thời gian, chế độ, bộ lọc, điểm số). |
| `session_answers` | Từng câu trả lời trong mỗi phiên (giữ nguyên thứ tự trộn câu/đáp án). |
| `question_stats` | Thống kê số lần đúng/sai, đánh dấu sao và ghi chú cá nhân cho từng câu. |
| `v_clo_progress` | View tổng hợp tiến độ và độ chính xác theo từng CLO. |
| `v_wrong_questions` | View liệt kê các câu đang sai cần ôn tập lại. |
