#include <charls/jpegls_decoder.hpp>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <iostream>
#include <iterator>
#include <stdexcept>
#include <vector>

int main(int argc, char** argv) {
    if (argc != 2) return 64;
    try {
        std::ifstream input{argv[1], std::ios::binary};
        if (!input) throw std::runtime_error{"Unable to open the JPEG-LS input"};
        const std::vector<uint8_t> wire(std::istreambuf_iterator<char>{input}, {});
        charls::jpegls_decoder decoder{wire, true};
        const auto frame = decoder.frame_info();
        const auto indices = decoder.decode<std::vector<uint8_t>>();
        const auto format = decoder.compressed_data_format();
        const bool abbreviated = format == charls::compressed_data_format::abbreviated_image_data;
        if (!abbreviated && format != charls::compressed_data_format::interchange) {
            throw std::runtime_error{"Expected image data"};
        }
        const unsigned stride = frame.bits_per_sample > 8 ? 2 : 1;
        std::cout << "{\"format\":\"" << (abbreviated ? "abbreviated" : "interchange") << "\",\"selectors\":[";
        for (int i = 0; i < frame.component_count; ++i) {
            if (i) std::cout << ',';
            std::cout << decoder.get_mapping_table_id(i);
        }
        std::cout << "],\"indices\":[";
        for (std::size_t at = 0; at < indices.size(); at += stride) {
            uint16_t value = indices[at];
            if (stride == 2) std::memcpy(&value, indices.data() + at, stride);
            if (at) std::cout << ',';
            std::cout << value;
        }
        std::cout << "]}\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
