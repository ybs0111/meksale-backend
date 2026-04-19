const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

// 업로드 디렉토리 — 없으면 자동 생성.
const UPLOAD_DIR = path.join(__dirname, '../../uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// 허용 MIME 타입
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || '.jpg';
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`;
    cb(null, unique);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MIME.has(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('invalid_file_type'));
    }
  },
});

// POST /uploads/image
// multipart/form-data, field name: "image"
// 로그인 필수. 점주/관리자만 업로드 가능 (고객은 리뷰 이미지 없음).
router.post('/image', authenticate, (req, res) => {
  upload.single('image')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'file_too_large', max_mb: 5 });
      }
      if (err.message === 'invalid_file_type') {
        return res.status(400).json({ error: 'invalid_file_type', allowed: 'jpeg, png, webp' });
      }
      return res.status(400).json({ error: 'upload_failed' });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'no_file' });
    }

    // 클라이언트가 사용할 공개 URL
    const baseUrl = process.env.API_BASE_URL || `http://localhost:${process.env.PORT || 4000}`;
    const imageUrl = `${baseUrl}/uploads/${req.file.filename}`;

    return res.status(201).json({ image_url: imageUrl });
  });
});

module.exports = router;
