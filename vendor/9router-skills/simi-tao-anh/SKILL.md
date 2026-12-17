---
name: simi-tao-anh
description: Tạo hoặc chỉnh ảnh (xóa chữ, retouch, đổi màu, đổi nền, outpaint) qua Simi Gateway bằng model ảnh tốt nhất đang có, hoặc tự thiết kế ảnh có chữ (poster, banner, bài đăng, thumbnail, infographic) bằng HTML rồi xuất qua design_render; lưu file ảnh về máy và hiển thị trong chat. Dùng khi user yêu cầu tạo, vẽ, thiết kế, sửa hoặc xóa chữ trên ảnh.
---

# Simi - Tạo ảnh

## Dùng khi

- User nhờ tạo / vẽ / thiết kế ảnh, hoặc sửa ảnh có sẵn: đổi màu, đổi nền, tách nền,
  xoá chữ, làm nét, outpaint, ghép ảnh.
- Không dùng khi user chọn skill Muse hoặc ghi đích danh "Muse" → `muse-tao-anh`;
  làm video → `simi-tao-video`.

## Chọn công cụ ngay từ đầu (không thử cách khác trước)

| Yêu cầu | Công cụ |
|---|---|
| Đổi màu chữ / logo phẳng, xoá nền logo / chữ ký / con dấu trên nền trơn, làm nét, cắt, xoay, chỉnh sáng, xoá chữ trên nền phẳng, chèn logo | `image_retouch` – 1 lần gọi, vài giây, giữ đúng mọi chi tiết |
| Đổi màu sản phẩm có bóng đổ, đổi nền thành cảnh khác, tách nền ảnh chụp, thêm / bớt vật thể, đổi phong cách, ghép nhiều ảnh | `image_generate` với `task` (bảng dưới) |
| Poster, banner, bài đăng, ảnh có chữ tiếng Việt – phiên có `design_render` | tự thiết kế HTML → `design_render` |
| Ảnh chụp / tranh mới | `image_generate` |

Không tự viết script Python / Node / PowerShell để xử lý ảnh khi đã có các công cụ trên.
Logo chữ đen nền màu → chữ trắng nền trong suốt:
`image_retouch` `ops: [{op:"transparent", mode:"all"}, {op:"recolor", to:"#ffffff"}]`, `output_path` đuôi `.png`.

## Các bước với `image_generate` (công cụ MCP `simi_browser`)

1. Chọn `task` khi hợp – công cụ tự thêm phần "giữ nguyên gì" đã thử kỹ, prompt chỉ cần tả phần đổi:

   | `task` | Dùng cho | Cần |
   |---|---|---|
   | `recolor` | đổi màu sản phẩm / vật, giữ chữ, logo, bố cục | `source_path` |
   | `background` | thay nền, giữ nguyên chủ thể | `source_path` |
   | `remove_background` | tách nền → PNG trong suốt | `source_path` |
   | `edit` | sửa chi tiết khác (xoá vật, thêm vật, outpaint…) | `source_path` |
   | `banner` | banner / poster có chữ bằng model ảnh | – |
   | `character` | nhân vật, mascot | – |

2. Chữ / logo phải giữ nguyên (sửa ảnh) hoặc phải in đúng (tạo ảnh) → `keep_text`, mỗi dòng
   đúng từng ký tự có dấu (đọc từ ảnh gốc), vd `["MÁY HÚT BỤI UQ Q5", "Giá: 2.490.000đ"]`.
3. `output_path` tuyệt đối: `<thư mục làm việc>/outputs/<ten-ngan-khong-dau>.png`, tên mới mỗi lần. Mặc định ảnh lưu
   trên kho ảnh Gateway: kết quả có `id`, `preview_url`, `original_url`, `light_url` – không có file trong outputs;
   chỉ khi Gateway lưu lỗi mới có `path` tại máy (`store_error` nói lý do). Sửa tiếp ảnh đó: `source_media_id` = `id`.
   Sửa ảnh: bỏ trống `size` (tự giữ tỉ lệ ảnh gốc). Ảnh mới: `size` vuông / dọc / ngang theo mục đích.
4. Mức ảnh `tier`: bỏ trống = `balanced` (mặc định). `preview` khi user cần nháp xem nhanh;
   `final` cho bản in / đăng chính thức (tự kiểm tra kỹ, sai thì tự làm lại 1 lần).
   `variants` 2–4 chỉ khi user xin nhiều phương án (mỗi phương án tốn 1 lượt ảnh).
5. Giữ đúng sản phẩm / logo / người mẫu từ ảnh khác: `ref_paths` (tối đa 3), prompt nói rõ mỗi ảnh dùng làm gì.
6. Gọi **một lần** cho mỗi yêu cầu. Công cụ tự chọn model ảnh theo model chat người dùng đang chọn
   (GPT → gpt-image, Gemini → Gemini), tự dự phòng, lưu file. **Không bao giờ tự dùng Muse.**

## Ảnh có chữ / thiết kế: `design_render` (kiểu Claude Desktop)

- Phiên có `design_render` (Văn Phòng AI, server `vp_browser`) → tự viết 1 trang HTML / CSS / SVG
  đúng khổ rồi gọi `design_render` (`html`, `path` = `<thư mục làm việc>/outputs/<ten>.png|.jpg|.pdf`,
  `width`, `height`). Chữ tiếng Việt đúng 100 %, nét, đúng màu thương hiệu. Đang dùng model Claude:
  đây là cách mặc định để "tạo ảnh" có chữ.
- Làm đẹp: 1 ý chính + 1 điểm nhấn lớn, lưới căn lề, tối đa 2 font Google có tiếng Việt
  (Be Vietnam Pro, Montserrat, Inter, Lexend, Playfair Display…), 3–5 màu, trang trí bằng SVG / gradient.
- Cần ảnh chụp / tranh chân thực: `image_generate` tạo phần ảnh **không chữ** → đặt làm nền trong HTML → phủ chữ.

## Tự kiểm tra

- `image_generate` trả trường `check` (công cụ đã so ảnh gốc – ảnh kết quả: chữ, logo, bố cục, đúng yêu cầu).
  **Không mở lại ảnh để xem** – mỗi lần mở là thêm 1 vòng AI và ảnh nằm lại trong lịch sử chat.
- `check.ok:false` → nói ngắn chỗ chưa đạt (`text_issues` / `notes`) và hỏi user có muốn làm lại không
  (hoặc gọi lại với `tier:"final"`). `check.skipped` → nói "chưa tự kiểm tra được", không tự mở ảnh.
- `design_render`: xem ảnh xem trước + đọc cảnh báo (chữ tràn, bị cắt, bị đè) → sửa, tối đa 3 vòng.
- `image_retouch`: xem ảnh kết quả, chỉ sửa khi lỗi thấy rõ ở cỡ bình thường, tối đa 2 lần.

## Xong khi

- Có ảnh (`ok:true`: `id` trên kho Gateway, hoặc file tại máy khi Gateway lỗi), đã hiện bằng giá trị `show`,
  trả lời **1–2 câu**: đã làm gì + kết quả tự kiểm tra; rồi **kết thúc lượt** – không tạo lại,
  không kể prompt, model, tham số.
- Lỗi: 1 câu lý do chính + gợi ý (thử lại sau ít phút / đổi model chat); không thử tiếp nhiều cách, không chuyển sang Muse.
- For an ordinary user, report progress and the saved image in natural language. Do not show request JSON,
  API calls, curl commands, tool/function-call syntax, `<tool_call>` markup, key values or provider parameters.

## Ví dụ

1. Ảnh máy hút bụi + "đổi thân vàng thành đỏ, phần đen thành trắng, giữ nguyên chữ" →
   `image_generate {task:"recolor", source_path:"<ảnh>", prompt:"yellow body to rich red; black handle and base to white", keep_text:["MÁY HÚT BỤI UQ Q5","UNIQ","Giá: 2.490.000đ"], output_path:"…/outputs/may-hut-bui-do.png"}` →
   "Đã đổi thân máy sang đỏ, tay cầm và đế sang trắng. Tự kiểm tra: chữ và logo giữ nguyên."
2. "Vẽ ảnh góc học tập gọn gàng, ánh sáng ấm cho bài đăng" →
   `image_generate {prompt:"<60–150 từ tiếng Anh>", size:"1024x1024", output_path:"…/outputs/goc-hoc-tap.png"}`.
3. "Làm poster khai trương 'GIẢM 30%'" → có `design_render`: HTML → `design_render`;
   không có: `image_generate {task:"banner", prompt:"…", keep_text:["GIẢM 30%"], tier:"final"}`.
4. "Tách nền ảnh sản phẩm này" → `image_generate {task:"remove_background", source_path:"<ảnh>", prompt:"", output_path:"…/outputs/san-pham-tach-nen.png"}`.

## Viết prompt

Viết **bằng tiếng Anh**, 60–150 từ (ảnh mới), không chuyển nguyên câu ngắn của user:
chủ thể + hành động, bối cảnh / bố cục / góc máy, phong cách (professional product photo,
flat vector illustration, 3D render…), ánh sáng / màu / chất liệu, `high detail, sharp focus`,
điều cần tránh (no watermark, no extra text, no distorted hands). Chữ trong ảnh giữ tiếng Việt
có dấu, trong ngoặc kép, thật ngắn. Yêu cầu chung chung thì tự bổ sung chi tiết, không hỏi lại.

Sửa ảnh: luôn dùng ảnh user gửi (hoặc ảnh vừa tạo) làm `source_path`, không âm thầm tạo ảnh mới.
Ảnh bán hàng phải giữ ĐÚNG sản phẩm: (1) đổi nền mà sản phẩm đứng yên → `task:"background"`;
(2) cần cảnh mới hoàn toàn → tạo nền không có sản phẩm rồi ghép sản phẩm cắt từ ảnh gốc
bằng `image_retouch` / `design_render`. Không gọi ảnh tạo ra là ảnh thật hay tài liệu đã xác minh.

## Lỗi mạng và quyền

If network access needs approval or is sandbox-blocked, ask the user to approve
internet access for this request. Do not tell the user to run Repair for that case
and do not call it a DNS error. Report DNS only when name resolution itself failed
in the returned error. Repair is appropriate only when the installer-managed
credential or installed skill/runtime is missing.

Mỗi ảnh mất khoảng 20–45 giây và tốn quota. Không retry khi chưa biết lần trước
đã tạo job hay chưa. Không tạo nhiều ảnh nếu user không yêu cầu.

## Khối lệnh dự phòng (chỉ khi phiên KHÔNG có công cụ `image_generate`)

Mở `references/khoi-lenh.md` (cùng thư mục với file này) và chạy đúng **một** khối lệnh trong đó:
khối tự lấy key qua `ltn-codex-token`, gọi `https://ai.simi.vn/v1` (`/models/image` để chọn model ảnh
cùng hãng với model chat đang dùng), curl `--max-time 170`, nhớ model lỗi trong `simi-image-bad.json`;
`ok:true` thì hiển thị ảnh và kết thúc lượt. Chưa có file đó (máy chưa cập nhật) → báo user bấm
Cập nhật SIMI. User chat bằng Muse thì dùng `muse-tao-anh`.
