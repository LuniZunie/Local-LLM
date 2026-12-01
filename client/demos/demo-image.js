const zlib = require("node:zlib");

const PNG_SIGNATURE = Buffer.from([ 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A ]);

function makeChunk(type, data) {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);

    const typeAndData = Buffer.concat([ Buffer.from(type), data ]);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(zlib.crc32(typeAndData));

    return Buffer.concat([ length, typeAndData, checksum ]);
}

function colorAt(x, y, size) {
    const BLUE = [ 30, 60, 200 ];
    const RED = [ 220, 30, 30 ];
    const YELLOW = [ 250, 220, 30 ];

    const center = size / 2;
    const radius = size / 3;
    const distanceX = x - center;
    const distanceY = y - center;
    const insideCircle = distanceX * distanceX + distanceY * distanceY < radius * radius;
    const insideCorner = x > size * 0.7 && y > size * 0.7;

    if (insideCircle) return RED;
    if (insideCorner) return YELLOW;
    return BLUE;
}

function makeDemoImage(size = 256) {
    const bytesPerRow = 1 + size * 3;
    const pixels = Buffer.alloc(bytesPerRow * size);

    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const [ red, green, blue ] = colorAt(x, y, size);
            const position = y * bytesPerRow + 1 + x * 3;
            pixels[position] = red;
            pixels[position + 1] = green;
            pixels[position + 2] = blue;
        }
    }

    const header = Buffer.alloc(13);
    header.writeUInt32BE(size, 0);
    header.writeUInt32BE(size, 4);
    header[8] = 8;
    header[9] = 2;

    return Buffer.concat([
        PNG_SIGNATURE,
        makeChunk("IHDR", header),
        makeChunk("IDAT", zlib.deflateSync(pixels)),
        makeChunk("IEND", Buffer.alloc(0))
    ]);
}

module.exports = makeDemoImage;
